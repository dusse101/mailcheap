import "server-only";
import { after } from "next/server";

// Fork: tacoandtell.com caches issues for an hour, so MailCheap tells it when what's on the web changed: a send finished
// (lib/sending.js settleCampaign), or anything that refreshes the archive here (lib/archive-data.js revalidateArchive).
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

// Fire and forget: runs after the response, never throws and never makes its caller wait.
export function revalidateSite(env = process.env) {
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
