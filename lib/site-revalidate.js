import "server-only";
import { after } from "next/server";
import { goesOnWeb } from "@/lib/publish-to";

// Fork: tacoandtell.com caches issues for an hour, so MailCheap tells it when one it shows changed: an issue became sent
// (settleCampaign and publishOnWeb in lib/sending.js, endSendHold in lib/sending-checks.js), or a sent one's page was edited,
// pinned, moved or removed (lib/actions/campaigns.js). Not revalidateArchive: the archive here shows an issue as soon as its
// send starts, but the site only once it's sent, and a POST before that would only cache the old list again.
// SITE_REVALIDATE_URL and SITE_REVALIDATE_SECRET both set, or it does nothing.
const TIMEOUT_MS = 5000;

async function postRevalidate(url, secret) {
	try {
		// A redirect would turn the POST into a GET or drop the secret: the URL has to be the final one.
		const response = await fetch(url, {
			method: "POST",
			headers: { Authorization: `Bearer ${secret}` },
			redirect: "error",
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		if (!response.ok) console.error(`[site-revalidate] The site answered ${response.status}`);
	} catch (error) {
		console.error(`[site-revalidate] ${error?.name === "TimeoutError" ? "Timed out" : "Could not reach the site"}`);
	}
}

// campaign: with the status, publishTo and archiveListed it has on the site, or had until this change. Any the site doesn't
// show is ignored. Fire and forget: runs after the response, never throws and never makes its caller wait.
export function revalidateSite(campaign, env = process.env) {
	if (campaign?.status !== "sent" || !goesOnWeb(campaign) || campaign.archiveListed === false) return;
	const url = env.SITE_REVALIDATE_URL?.trim();
	const secret = env.SITE_REVALIDATE_SECRET?.trim();
	if (!url || !secret) return;
	if (!url.startsWith("https://")) {
		console.error("[site-revalidate] SITE_REVALIDATE_URL has to start with https://");
		return;
	}
	try {
		after(() => postRevalidate(url, secret));
	} catch {
		// after() only works while a request is handled.
		void postRevalidate(url, secret);
	}
}
