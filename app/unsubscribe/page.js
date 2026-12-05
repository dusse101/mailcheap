import { CircleAlert, Link2Off, MailCheck, MailX } from "lucide-react";
import PageBrand, { BrandActions, BrandLink } from "@/components/PageBrand";
import StyleTheme from "@/components/StyleTheme";
import { Button } from "@/components/ui/button";
import { UNSUBSCRIBABLE_STATUSES } from "@/lib/contact-status";
import { connectDb } from "@/lib/db";
import { brandTitle, getPublicBrand } from "@/lib/public-brand";
import { findNewsletterAnywhere } from "@/lib/public-newsletters";
import { verifyUnsubscribeToken } from "@/lib/unsubscribe";
import Contact from "@/models/Contact";

// The URL carries the unsubscribe token: keep it out of search results and referrer headers.
export function generateMetadata() {
	const brand = getPublicBrand();
	return {
		title: brand ? brandTitle(brand, "Unsubscribe") : "Unsubscribe",
		robots: { index: false, follow: false },
		referrer: "no-referrer",
	};
}

export default async function UnsubscribePage({ searchParams }) {
	const { token, status } = await searchParams;
	const validToken = typeof token === "string" ? token : null;
	const reference = verifyUnsubscribeToken(validToken);
	const subscription = reference ? await getSubscription(reference) : null;
	const view = getView({ reference, status, subscription });
	const { icon: Icon, title, description } = getCopy(view, subscription?.newsletterName);
	const hasForm = view === "confirm" || view === "error";
	const brand = getPublicBrand();

	if (brand) {
		const copy = getBrandCopy(view, brand);
		return (
			<PageBrand brand={brand} eyebrow={copy.eyebrow} title={copy.title}>
				<p>{copy.description}</p>
				<BrandActions>
					{hasForm && (
						<form method="post" action={`/api/unsubscribe?token=${validToken}`}>
							<input type="hidden" name="source" value="page" />
							<button type="submit" className="tt-button tt-primary">
								Unsubscribe
							</button>
						</form>
					)}
					<BrandLink href={brand.issuesUrl} primary={!hasForm}>
						Read past issues
					</BrandLink>
				</BrandActions>
			</PageBrand>
		);
	}

	return (
		<main className="flex min-h-dvh items-center justify-center bg-background px-4 py-16">
			<StyleTheme theme={subscription?.theme} />
			<div className="w-full max-w-sm rounded-xl bg-card p-6 text-center shadow-border sm:p-8">
				<div className="mx-auto flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
					<Icon className="size-5" aria-hidden="true" />
				</div>
				<h1 className="mt-4 text-lg font-theme-heading text-balance">{title}</h1>
				<p className="mt-1.5 text-sm leading-relaxed text-pretty text-muted-foreground">
					{description}
				</p>

				{hasForm && (
					<form method="post" action={`/api/unsubscribe?token=${validToken}`} className="mt-6">
						<input type="hidden" name="source" value="page" />
						<Button type="submit" size="lg" className="w-full">
							Unsubscribe
						</Button>
					</form>
				)}
			</div>
		</main>
	);
}

async function getSubscription({ contactId, newsletterId }) {
	try {
		await connectDb();
		const newsletter = await findNewsletterAnywhere({ _id: newsletterId });
		const contact =
			newsletter &&
			(await Contact.findOne({ accountId: newsletter.accountId, _id: contactId, newsletterId })
				.select({ status: 1 })
				.lean());
		return {
			newsletterName: newsletter?.name,
			theme: newsletter?.theme,
			isSubscribed: !contact || UNSUBSCRIBABLE_STATUSES.includes(contact.status),
		};
	} catch (error) {
		console.error("[unsubscribe] Could not load the subscription:", error.message);
		return { isSubscribed: true };
	}
}

function getView({ reference, status, subscription }) {
	if (!reference) return "invalid";
	if (status === "done" || status === "error") return status;
	return subscription?.isSubscribed === false ? "done" : "confirm";
}

function getCopy(view, newsletterName) {
	const name = newsletterName || "this newsletter";
	return {
		invalid: {
			icon: Link2Off,
			title: "This link doesn't work",
			description:
				"Open the unsubscribe link from the email again, or reply to the email to ask to be removed.",
		},
		confirm: {
			icon: MailX,
			title: `Unsubscribe from ${name}?`,
			description: "You'll stop receiving its emails.",
		},
		error: {
			icon: CircleAlert,
			title: "Something went wrong",
			description: `You're still subscribed to ${name}. Try again in a minute.`,
		},
		done: {
			icon: MailCheck,
			title: "You're unsubscribed",
			description: `You won't receive emails from ${name} anymore.`,
		},
	}[view];
}

function getBrandCopy(view, brand) {
	return {
		invalid: {
			eyebrow: "Hmm",
			title: "This link doesn't work",
			description: `Open the unsubscribe link in the email again, or reply to any issue and we'll take you off the list.`,
		},
		confirm: {
			eyebrow: "Unsubscribe",
			title: `Unsubscribe from ${brand.name}?`,
			description: "You'll stop getting the weekly email. No hard feelings.",
		},
		error: {
			eyebrow: "Uh oh",
			title: "Something went wrong",
			description: `You're still subscribed to ${brand.name}. Give it another try in a minute.`,
		},
		done: {
			eyebrow: "All set",
			title: "You're unsubscribed",
			description: `You won't get any more emails from ${brand.name}. Changed your mind? You can sign up again anytime at ${new URL(brand.siteUrl).hostname}.`,
		},
	}[view];
}
