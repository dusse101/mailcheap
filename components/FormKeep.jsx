"use client";

import { HeartHandshake, Link2Off, MailCheck } from "lucide-react";
import CardNotice from "@/components/CardNotice";
import { Button } from "@/components/ui/button";
import { fillText } from "@/lib/fill-text";
import { getTexts } from "@/lib/languages";

// Only the button's POST keeps. It posts to /api/keep, not a server action: without JavaScript,
// Next.js accepts the action and then never sends the page back. texts: the newsletter's language's (lib/languages.js).
export default function FormKeep({ token, newsletterName, archiveUrl, outcome = "form", texts = getTexts() }) {
	const values = { name: newsletterName };

	if (outcome === "done") {
		return (
			<CardNotice icon={MailCheck} tone="success" title={fillText(texts.keptTitle, values)} focusTitle>
				{texts.keptText}
				{archiveUrl && (
					<Button asChild size="lg" variant="outline" className="mt-6 w-full">
						<a href={archiveUrl}>{texts.pastIssues}</a>
					</Button>
				)}
			</CardNotice>
		);
	}

	if (outcome === "closed") {
		return (
			<CardNotice icon={Link2Off} title={texts.linkBroken}>
				{fillText(texts.keepInvalid, values)}
				{archiveUrl && (
					<Button asChild size="lg" variant="outline" className="mt-6 w-full">
						<a href={archiveUrl}>{texts.signUpAgain}</a>
					</Button>
				)}
			</CardNotice>
		);
	}

	return (
		<CardNotice icon={HeartHandshake} title={fillText(texts.keepTitle, values)}>
			{texts.keepWaiting}
			<form method="post" action="/api/keep" className="mt-6">
				<input type="hidden" name="token" value={token} />
				<Button type="submit" size="lg" className="w-full">
					{texts.keepButton}
				</Button>
			</form>
		</CardNotice>
	);
}
