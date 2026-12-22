import { Link2Off } from "lucide-react";
import CardNotice from "@/components/CardNotice";
import FormConfirm from "@/components/FormConfirm";
import FormConfirmBrand from "@/components/FormConfirmBrand";
import { PageBrandConfirmClosed, PageBrandConfirmInvalid } from "@/components/PageBrand";
import StyleTheme from "@/components/StyleTheme";
import { hasPublishedIssue } from "@/lib/archive-data";
import { getArchiveUrls } from "@/lib/archive-hosts";
import { verifyConfirmToken } from "@/lib/confirmation";
import { connectDb } from "@/lib/db";
import { getTextDirection, getTexts, readLanguage } from "@/lib/languages";
import { brandTitle, getPublicBrand } from "@/lib/public-brand";
import { findOpenNewsletter } from "@/lib/public-newsletters";
import { markConfirmOpened } from "@/lib/signup-funnel";
import Contact from "@/models/Contact";

// The URL carries the confirmation token: keep it out of search results and referrer headers.
export function generateMetadata() {
	const brand = getPublicBrand();
	const title = "Confirm your subscription";
	return {
		title: brand ? brandTitle(brand, title) : title,
		robots: { index: false, follow: false },
		referrer: "no-referrer",
	};
}

export default async function ConfirmPage({ searchParams }) {
	const { token } = await searchParams;
	const validToken = typeof token === "string" ? token : null;
	const reference = verifyConfirmToken(validToken);
	const newsletter = reference ? await getNewsletter(reference.newsletterId) : null;
	const lookup = newsletter ? await getContact(newsletter, reference.contactId) : null;
	const outcome = confirmOutcome(newsletter, lookup);
	const brand = getPublicBrand();
	if (lookup?.contact?.status === "pending") await noteOpened(newsletter, reference.contactId);

	if (brand) {
		if (outcome === "confirm" || outcome === "done") {
			return <FormConfirmBrand brand={brand} token={validToken} fromEmail={newsletter.fromEmail} confirmed={outcome === "done"} />;
		}
		return outcome === "closed" ? <PageBrandConfirmClosed brand={brand} /> : <PageBrandConfirmInvalid brand={brand} />;
	}
	const texts = getTexts(newsletter?.language);

	return (
		<main
			lang={readLanguage(newsletter?.language)}
			dir={getTextDirection(newsletter)}
			className="flex min-h-dvh items-center justify-center bg-background px-4 py-16"
		>
			<StyleTheme theme={newsletter?.theme} />
			{newsletter ? (
				<FormConfirm
					token={validToken}
					newsletterName={newsletter.name}
					fromName={newsletter.fromName}
					fromEmail={newsletter.fromEmail}
					archiveUrl={newsletter.isArchiveLive ? getArchiveUrls(newsletter).siteIndex : null}
					texts={texts}
				/>
			) : (
				<CardNotice icon={Link2Off} title={texts.linkBroken}>
					{texts.confirmExpired}
				</CardNotice>
			)}
		</main>
	);
}

// Fork, for the branded page. pending: the page confirms. active or dormant: they already confirmed, including after a
// refresh; dormant is still on the list, and only the keep link or signing up again brings it back to active.
// Anything else (left, bounced, complained, gone): nothing to confirm, so it can't look like a way back on.
const CONFIRMED_STATUSES = ["active", "dormant"];

function confirmOutcome(newsletter, lookup) {
	if (!newsletter) return "invalid";
	if (lookup?.failed) return "confirm";
	if (lookup?.contact?.status === "pending") return "confirm";
	if (CONFIRMED_STATUSES.includes(lookup?.contact?.status)) return "done";
	return "closed";
}

async function getNewsletter(newsletterId) {
	try {
		await connectDb();
		const newsletter = await findOpenNewsletter({ _id: newsletterId });
		return newsletter && { ...newsletter, isArchiveLive: newsletter.archiveEnabled && (await hasPublishedIssue(newsletter)) };
	} catch (error) {
		console.error("[confirm] Could not load the newsletter:", error.message);
		return null;
	}
}

async function getContact(newsletter, contactId) {
	try {
		await connectDb();
		const contact = await Contact.findOne({ accountId: newsletter.accountId, _id: contactId, newsletterId: newsletter._id })
			.select({ status: 1 })
			.lean();
		return { contact };
	} catch (error) {
		console.error("[confirm] Could not load the contact:", error.message);
		return { failed: true };
	}
}

// Fork: the signup funnel's "opened" step, noted before the page confirms. A failure here still lets it confirm.
async function noteOpened(newsletter, contactId) {
	try {
		await markConfirmOpened({ accountId: newsletter.accountId, newsletterId: newsletter._id, contactId });
	} catch (error) {
		console.error("[confirm] Could not note the open:", error.message);
	}
}
