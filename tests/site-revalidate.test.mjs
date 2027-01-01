import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { SEND_HOLD_PAUSE_CODE } from "../lib/sending-check-codes.js";
import { activate, addAuthor, as, callApi, catchRedirect, form, jsonRequest, mockService, signIn, startTestApp, withEnv } from "./helpers/app.mjs";
import { flushAfter } from "./stubs/next-server.mjs";
import { published } from "./stubs/qstash.mjs";

// Fork: a reading site that caches issues and shows only sent ones gets one POST when such an issue changed: it became sent,
// or its page was edited or unpublished. Not while a send goes out, is held or is email only. Off without both variables, and it never fails or holds up a send.
const SITE = "https://reading-site.example.com";
const ON = { SITE_REVALIDATE_URL: `${SITE}/api/revalidate`, SITE_REVALIDATE_SECRET: "test-revalidate-secret" };
const SENT = { status: "sent" };
let app;
let m;
let user;
let processed = 0;
let posts = [];
let answer;

before(async () => {
	app = await startTestApp({ QSTASH_CURRENT_SIGNING_KEY: "sig-current", QSTASH_NEXT_SIGNING_KEY: "sig-next" });
	m = {
		campaigns: await import("../app/(app)/campaigns/actions.js"),
		contacts: await import("../app/(app)/contacts/actions.js"),
		newsletters: await import("../app/(app)/newsletters/actions.js"),
		apiKeys: await import("../app/(app)/api-keys/actions.js"),
		sendBatchRoute: await import("../app/api/jobs/send-batch/route.js"),
		site: await import("../lib/site-revalidate.js"),
		scheduling: await import("../lib/scheduling.js"),
		checks: await import("../lib/sending-checks.js"),
		Account: (await import("../models/Account.js")).default,
		Campaign: (await import("../models/Campaign.js")).default,
		Newsletter: (await import("../models/Newsletter.js")).default,
	};
	mockService(SITE, async (url, init) => {
		const campaign = await m.Campaign.findOne({ accountId: user.accountId }).sort({ _id: -1 }).lean();
		posts.push({ path: url.pathname, method: init.method, authorization: new Headers(init.headers).get("authorization"), redirect: init.redirect, hasTimeout: Boolean(init.signal), status: campaign?.status });
		return answer();
	});
	user = await signIn("site-revalidate@example.com");
	await activate(user);
	const url = await as(user, () => catchRedirect(m.newsletters.saveNewsletter(null, form({ name: "Site notes", slug: "site-notes", postalAddress: "1 Main St, Paris" }))));
	user.newsletterId = url.split("/").at(-1);
	await m.Newsletter.updateOne({ accountId: user.accountId, _id: user.newsletterId }, { $set: { archiveEnabled: true } });
	await addAuthor(user);
	await as(user, () => m.contacts.importContacts({ newsletterId: user.newsletterId, consent: true, rows: [{ email: "reader@example.org", status: "active" }] }));
	user.key = (await as(user, () => m.apiKeys.createApiKey(null, form({ name: "Agent", level: "full" })))).key;
	await flushAfter();
});

beforeEach(() => {
	posts = [];
	answer = () => ({ ok: true });
});

after(() => app?.stop());

async function draft(publishTo) {
	const id = (await as(user, () => catchRedirect(m.campaigns.createCampaign(user.newsletterId)))).split("/").at(-1);
	assert.deepEqual(await as(user, () => m.campaigns.saveCampaign(id, { subject: "Issue", previewText: "This week", body: "<p>Hello readers</p>" })), { ok: true });
	if (publishTo) assert.deepEqual(await as(user, () => m.campaigns.setCampaignPublishTo(id, publishTo)), { ok: true });
	return id;
}

async function runSendJobs() {
	while (processed < published.length) {
		const { url, body } = published[processed++];
		if (url.endsWith("/api/jobs/send-batch")) await m.sendBatchRoute.POST(jsonRequest(url, { method: "POST", body }));
	}
}

const load = (id) => m.Campaign.findOne({ accountId: user.accountId, _id: id }).lean();

async function start(id) {
	assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(id, {})), { ok: true });
	await flushAfter();
}

async function statusAfterSending(id) {
	await start(id);
	await runSendJobs();
	await flushAfter();
	return (await load(id)).status;
}

// Runs with the console's errors kept instead of printed.
async function withErrors(run) {
	const errors = [];
	const original = console.error;
	console.error = (...args) => errors.push(args.join(" "));
	try {
		await run();
	} finally {
		console.error = original;
	}
	return errors;
}

describe("telling the reading site", () => {
	test("a send posts once in all: when it finishes, not when it starts, with the secret", async () => {
		await withEnv(ON, async () => {
			const id = await draft();
			await start(id);
			assert.equal((await load(id)).status, "sending");
			assert.deepEqual(posts, [], "the site doesn't show it yet");
			await runSendJobs();
			await flushAfter();
		});
		assert.deepEqual(posts, [{ path: "/api/revalidate", method: "POST", authorization: "Bearer test-revalidate-secret", redirect: "error", hasTimeout: true, status: "sent" }]);
	});

	test("publishing on the web, editing the page and unpublishing each post", async () => {
		await withEnv(ON, async () => {
			const id = await draft("web");
			assert.deepEqual(posts, [], "a draft changes nothing on the web");
			assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(id, {})), { ok: true });
			await flushAfter();
			assert.deepEqual(posts.map(({ status }) => status), ["sent"]);

			const edited = await callApi("PATCH", `/api/v1/campaigns/${id}/archive`, { key: user.key, body: { title: "A better title" } });
			assert.equal(edited.status, 200, JSON.stringify(edited.body));
			await flushAfter();
			assert.equal(posts.length, 2);

			assert.equal((await as(user, () => m.campaigns.unpublishCampaign(id))).ok, true);
			await flushAfter();
			assert.equal(posts.length, 3);
		});
	});

	// What the site relies on (its lib/mailcheap.js and lib/issue-cache.js): with its read key, the page's own title, description and
	// content come under web, next to the email's as sent, and updatedAt moves, which is how it knows an issue it keeps has changed.
	test("a page edit reaches the site's read key under web, and bumps updatedAt", async () => {
		const readKey = (await as(user, () => m.apiKeys.createApiKey(null, form({ name: "Site", level: "read" })))).key;
		const id = await draft("web");
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(id, {})), { ok: true });
		await flushAfter();
		const read = async () => {
			const one = await callApi("GET", `/api/v1/campaigns/${id}`, { key: readKey });
			const list = await callApi("GET", "/api/v1/campaigns?newsletter=site-notes&status=sent&limit=200", { key: readKey });
			assert.equal(one.status, 200, JSON.stringify(one.body));
			const listed = list.body.campaigns.find((campaign) => campaign.id === id);
			assert.equal(listed.updatedAt, one.body.updatedAt, "the list and the issue agree on updatedAt");
			return { one: one.body, listed };
		};
		let last = await read();
		const edits = [
			[{ title: "A better title" }, (web) => assert.equal(web.title, "A better title")],
			[{ description: "A better description" }, (web) => assert.equal(web.description, "A better description")],
			[{ content: "<p>Only on the web</p>", format: "rich" }, (web) => assert.deepEqual([web.edited, web.format, /Only on the web/.test(web.content)], [true, "rich", true])],
			[{ content: "**Only** on the web", format: "markdown" }, (web) => assert.deepEqual([web.format, web.content], ["markdown", "**Only** on the web"])],
			[{ title: "", description: "", content: null }, (web) => assert.deepEqual([web.title, web.description, web.format, web.content], [null, null, null, null])],
			[{ slug: "moved-for-the-site" }, (_web, listed) => assert.equal(listed.archiveSlug, "moved-for-the-site")],
			[{ pinned: true }, (_web, listed) => assert.equal(listed.archivePinned, true)],
		];
		for (const [body, check] of edits) {
			await new Promise((resolve) => setTimeout(resolve, 5));
			const edited = await callApi("PATCH", `/api/v1/campaigns/${id}/archive`, { key: user.key, body });
			assert.equal(edited.status, 200, JSON.stringify(edited.body));
			const next = await read();
			check(next.one.web, next.listed);
			assert.equal(next.listed.web.title, next.one.web.title);
			assert.equal(next.listed.web.description, next.one.web.description);
			assert.deepEqual([next.one.subject, next.one.previewText, next.one.content], [last.one.subject, last.one.previewText, last.one.content], "the email's stay as sent");
			assert.ok(Date.parse(next.one.updatedAt) > Date.parse(last.one.updatedAt), `updatedAt moves on ${JSON.stringify(body)}`);
			last = next;
		}
	});

	test("a scheduled send posts once too, when it finishes", async () => {
		await withEnv(ON, async () => {
			const id = await draft();
			const scheduledAt = new Date();
			await m.Campaign.updateOne({ accountId: user.accountId, _id: id }, { $set: { status: "scheduled", scheduledAt } });
			const result = await m.scheduling.runScheduledSend({ accountId: String(user.accountId), campaignId: id, scheduledAt: scheduledAt.toISOString() });
			assert.equal(result.started, true, JSON.stringify(result));
			await flushAfter();
			assert.deepEqual(posts, []);
			await runSendJobs();
			await flushAfter();
			assert.deepEqual(posts.map(({ status }) => status), ["sent"]);
		});
	});

	test("an email-only issue never posts, and neither does one held, or edited before it's sent", async () => {
		await withEnv(ON, async () => {
			assert.equal(await statusAfterSending(await draft("email")), "sent");
			assert.deepEqual(posts, [], "email only");

			await m.Account.updateOne({ _id: user.accountId }, { $set: { sendingHold: { at: new Date(), reason: "A look first" } } });
			const held = await draft();
			await as(user, () => m.campaigns.sendCampaign(held, {}));
			await flushAfter();
			await m.Account.updateOne({ _id: user.accountId }, { $unset: { sendingHold: 1 } });
			assert.equal((await load(held)).status, "paused");
			assert.deepEqual(posts, [], "held");

			const going = await draft();
			await start(going);
			assert.equal((await callApi("PATCH", `/api/v1/campaigns/${going}/archive`, { key: user.key, body: { slug: "moved-early" } })).status, 200);
			await flushAfter();
			assert.deepEqual(posts, [], "still sending");
			await runSendJobs();
			await flushAfter();
			assert.equal(posts.length, 1);
		});
	});

	test("a held send an admin ends posts: it counts as sent from then on", async () => {
		await withEnv(ON, async () => {
			const id = await draft();
			await start(id);
			await m.Campaign.updateOne({ accountId: user.accountId, _id: id }, { $set: { status: "paused", pauseCode: SEND_HOLD_PAUSE_CODE } });
			assert.equal((await m.checks.endSendHold({ campaignId: id, admin: { email: "admin@example.com" } })).ok, true);
			await flushAfter();
			assert.deepEqual(posts.map(({ status }) => status), ["sent"]);
			await runSendJobs();
			await flushAfter();
			assert.equal(posts.length, 1);
		});
	});

	test("off unless both variables are set, and only to an https address", async () => {
		for (const env of [{}, { SITE_REVALIDATE_URL: ON.SITE_REVALIDATE_URL }, { SITE_REVALIDATE_SECRET: "x" }, { ...ON, SITE_REVALIDATE_URL: " " }]) m.site.revalidateSite(SENT, env);
		const errors = await withErrors(() => m.site.revalidateSite(SENT, { ...ON, SITE_REVALIDATE_URL: "http://reading-site.example.com/api/revalidate" }));
		assert.equal(errors.length, 1);
		assert.equal(await statusAfterSending(await draft()), "sent");
		assert.deepEqual(posts, []);
	});

	test("a site that's down, slow or refusing never fails a send, and the log has no secret", async () => {
		const answers = [
			() => new Response(null, { status: 503 }),
			() => Promise.reject(new TypeError("fetch failed: test-revalidate-secret")),
			() => Promise.reject(new DOMException("slow", "TimeoutError")),
		];
		for (const next of answers) {
			answer = next;
			posts = [];
			const errors = await withErrors(() => withEnv(ON, async () => assert.equal(await statusAfterSending(await draft()), "sent")));
			assert.equal(posts.length, 1);
			assert.ok(errors.some((line) => line.includes("[site-revalidate]")));
			assert.ok(!errors.join("\n").includes(ON.SITE_REVALIDATE_SECRET));
		}
	});

	test("the caller never waits for the site", async () => {
		let release;
		answer = () => new Promise((resolve) => (release = () => resolve({ ok: true })));
		assert.equal(m.site.revalidateSite(SENT, { ...process.env, ...ON }), undefined);
		const flushed = flushAfter();
		while (!release) await new Promise((resolve) => setImmediate(resolve));
		release();
		await flushed;
	});
});
