import { LogoLockup, LogoMark } from "../components/Logo";
import { hub, occasions } from "../occasions";
import "../styles/Home.css";

const features = [
	{
		title: "No more scrolling through 3,000 photos",
		copy: "Set the event start and end time. Recapd only pulls photos and videos from that window, so guests skip the endless camera roll dig.",
	},
	{
		title: "Original quality, not compressed copies",
		copy: "Scroll a fast grid, then open any photo at full resolution. Pinch to zoom, swipe to browse, save what you love.",
	},
	{
		title: "No app install for guests",
		copy: "Share a link or QR code. Guests open it, pick their photos, done. No sign-up, no account, no friction at the party.",
	},
	{
		title: "No lost uploads on bad wifi",
		copy: "Uploads stay visible while syncing. If one gets stuck on spotty venue wifi, skip it or retry. Nothing disappears silently.",
	},
	{
		title: "Every event detail in one place",
		copy: "Add the location, dress code, schedule and a note. Guests add it to their calendar and watch the countdown.",
	},
	{
		title: "Shoot straight into the album",
		copy: "The in-app camera saves photos and videos right into the event, so nothing needs sharing later.",
	},
];

const steps = [
	{
		step: "01",
		title: "Create the event",
		copy: "Pick the start and end times and Recapd knows exactly what to collect.",
	},
	{
		step: "02",
		title: "Invite everyone",
		copy: "Send a join link or QR code so guests can contribute from any phone in seconds.",
	},
	{
		step: "03",
		title: "Recapd finds the photos",
		copy: "When the event ends, Recapd scans each guest's camera roll for that time window and preselects the right shots and clips.",
	},
	{
		step: "04",
		title: "Relive the night",
		copy: "Browse the feed, zoom into moments, and download the memories you want to keep forever.",
	},
];

const useCases = [
	{
		label: "Birthdays",
		copy: "One shared album from 15 friends, collected in minutes instead of weeks of chasing.",
	},
	{
		label: "Weddings",
		copy: "Every guest's perspective of the first dance, the speeches, the late-night dance floor - all in one place.",
	},
	{
		label: "Concerts & festivals",
		copy: "That clip your friend got from the front row? It's already in the feed before you ask.",
	},
];

const faqs = [
	{
		q: "Do guests need to download the app?",
		a: "No. Guests scan the QR code or open the invite link and add photos straight from the browser, no account needed. They can also use the app if they prefer. Takes about 30 seconds.",
	},
	{
		q: "How does the auto-scan work?",
		a: "When you create an event, you set the start and end time. After the event, Recapd scans each guest's camera roll for photos and videos taken during that window. No manual sorting needed.",
	},
	{
		q: "What happens to my photos after the event?",
		a: "Albums are deleted automatically 14 days after the event ends, or 14 days after the album was created if that is later. Until then, anyone in the event can browse and download full-resolution copies. The host can delay the deletion once, by 7 days, during the last 2 days. An album with an event pass is kept for 60 days after the event ends. Albums hosted by someone with Pro are kept while the subscription is active, then deleted within about 30 days after it ends.",
	},
	{
		q: "Is Recapd free?",
		a: "Yes, for events up to 12 people, which is you plus 11 guests. If you're hosting something bigger, Pro is $39.99 for the first year with our launch offer, and only the host needs it. Every guest always joins free.",
	},
	{
		q: "Does it work on both iPhone and Android?",
		a: "Yes. Recapd is available on both the App Store and Google Play. Guests with any phone can contribute to the same event.",
	},
	{
		q: "How is this different from a shared album or Google Photos?",
		a: "Shared albums require everyone to manually upload. Recapd auto-scans the right time window, so guests just approve the photos it finds. No manual uploads, no forgotten photos, no setup headaches.",
	},
];

export function StoreBadges({ size = "default" }: { size?: "default" | "large" }) {
	const cls = size === "large" ? "store-badges store-badges-large" : "store-badges";
	return (
		<div className={cls}>
			<a
				href="https://apps.apple.com/app/recapd/id6758083751"
				className="store-badge"
				target="_blank"
				rel="noopener noreferrer"
				aria-label="Download Recapd on the App Store"
			>
				<img src="/app-store-badge.svg" alt="Download on the App Store" />
			</a>
			<a
				href="https://play.google.com/store/apps/details?id=com.zaimimran.recapd"
				className="store-badge google-play"
				target="_blank"
				rel="noopener noreferrer"
				aria-label="Get Recapd on Google Play"
			>
				<img src="/google-play-badge.png" alt="Get it on Google Play" />
			</a>
		</div>
	);
}

export default function Home() {
	return (
		<div className="home-page">
			<a className="skip-nav" href="#main-content">
				Skip to main content
			</a>

			<header className="site-nav">
				<div className="container site-nav-inner">
					<a href="/" className="nav-brand" aria-label="Recapd home">
						<LogoLockup size={34} />
					</a>
					<nav className="nav-links" aria-label="Primary">
						<a href="#pricing">Pricing</a>
						<a href="#faq">FAQ</a>
						<a href="#download" className="nav-cta">
							Get the app
						</a>
					</nav>
				</div>
			</header>

			<main id="main-content">
				<section className="hero" aria-label="Introduction">
					<div className="hero-backdrop hero-backdrop-left" aria-hidden="true" />
					<div className="hero-backdrop hero-backdrop-right" aria-hidden="true" />
					<div className="container hero-grid">
						<div className="hero-copy">
							<div className="eyebrow">
								<span className="eyebrow-dot" aria-hidden="true" />
								Automatic event photo sharing
							</div>
							<div className="hero-mark" aria-hidden="true">
								<LogoMark size={84} />
							</div>
							<h1>
								We find your event photos for you.{" "}
								<span className="h1-fade">Every guest, one tap.</span>
							</h1>
							<p className="hero-subtitle">
								Recapd scans each guest's camera roll for the photos and videos taken during your
								event and preselects them. One tap to share, and everything lands in one private
								album in full quality. Nobody has to ask "can you send me that?" ever again.
							</p>
							<div className="hero-actions">
								<a href="#download" className="primary-cta">
									Download free - try it at your next event
								</a>
								<StoreBadges />
							</div>
						</div>

						<div className="hero-visual">
							<div className="orbit-ring orbit-ring-one" aria-hidden="true" />
							<div className="orbit-ring orbit-ring-two" aria-hidden="true" />
							<div className="hero-phone hero-phone-main">
								<div className="hero-phone-topbar" aria-hidden="true" />
								<div className="hero-screen">
									<img
										src="/screenshots/timeline.jpg"
										alt="Recapd event album with a feed of photos and videos from every guest"
										fetchPriority="high"
									/>
								</div>
							</div>

							<div className="hero-stat hero-stat-top">
								<span className="stat-label">Auto-find</span>
								<span className="stat-value">Event photos preselected for you</span>
							</div>
							<div className="hero-stat hero-stat-bottom">
								<span className="stat-label">Feed behavior</span>
								<span className="stat-value">Tap, zoom, pan, relive</span>
							</div>
						</div>
					</div>
				</section>

				<section className="trust-strip" aria-label="Key benefits">
					<div className="container trust-strip-inner">
						<div className="trust-item">
							<span className="trust-icon" aria-hidden="true">
								<svg
									width="20"
									height="20"
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									strokeWidth="2"
									strokeLinecap="round"
									strokeLinejoin="round"
								>
									<rect x="5" y="2" width="14" height="20" rx="2" ry="2" />
									<line x1="12" y1="18" x2="12" y2="18" />
								</svg>
							</span>
							<span>Available on iOS & Android</span>
						</div>
						<div className="trust-divider" aria-hidden="true" />
						<div className="trust-item">
							<span className="trust-icon" aria-hidden="true">
								<svg
									width="20"
									height="20"
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									strokeWidth="2"
									strokeLinecap="round"
									strokeLinejoin="round"
								>
									<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
								</svg>
							</span>
							<span>Free for events up to 12 people</span>
						</div>
						<div className="trust-divider" aria-hidden="true" />
						<div className="trust-item">
							<span className="trust-icon" aria-hidden="true">
								<svg
									width="20"
									height="20"
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									strokeWidth="2"
									strokeLinecap="round"
									strokeLinejoin="round"
								>
									<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
									<circle cx="12" cy="7" r="4" />
								</svg>
							</span>
							<span>No account needed for guests</span>
						</div>
					</div>
				</section>

				<section className="problem" aria-labelledby="problem-heading">
					<div className="container problem-grid">
						<div className="problem-copy">
							<div className="section-kicker">Why it exists</div>
							<h2 id="problem-heading">
								10 phones at your birthday. Zero photos in your camera roll.
							</h2>
							<p>
								Someone got the perfect shot of the toast. Someone else caught the group photo. Good
								luck getting any of it. Between AirDrop fails, "I'll send it later," and group chat
								chaos - half those memories are already gone.
							</p>
						</div>
						<div className="problem-card">
							<div className="problem-statement">All the memories in one place</div>
							<div className="problem-stack">
								<div className="problem-item">
									<span>Before</span>
									<p>10 phones, 1 group chat, and a mess of missing shots nobody ever sends.</p>
								</div>
								<div className="problem-item problem-item-active">
									<span>With Recapd</span>
									<p>
										One shared feed that pulls the right photos and videos from every guest's phone.
										Automatically.
									</p>
								</div>
							</div>
						</div>
					</div>
				</section>

				<section className="proof" aria-labelledby="proof-heading">
					<div className="container proof-grid">
						<div className="proof-shots">
							<div className="proof-tile">
								<img
									src="/screenshots/home.jpg"
									alt="Recapd home screen with a list of event albums"
									loading="lazy"
									decoding="async"
								/>
							</div>
							<div className="proof-tile proof-tile-side">
								<img
									src="/screenshots/select-photos.jpg"
									alt="Guest picking photos from the night to add to the album"
									loading="lazy"
									decoding="async"
								/>
							</div>
						</div>
						<div className="proof-copy">
							<div className="section-kicker">What it feels like</div>
							<h2 id="proof-heading">
								The whole night in one album, from every phone in the room.
							</h2>
							<p>
								Recapd finds the photos from the night on each guest's phone. They tap share, and
								everything lands in one album you can browse, zoom and download in full quality.
							</p>
						</div>
					</div>
				</section>

				<section className="features" aria-labelledby="features-heading">
					<div className="container">
						<div className="section-heading">
							<div className="section-kicker">Core features</div>
							<h2 id="features-heading">Built for real events and real phones.</h2>
						</div>
						<div className="feature-grid">
							{features.map((feature) => (
								<article key={feature.title} className="feature-card">
									<div className="feature-card-top">
										<div className="feature-mark" aria-hidden="true" />
										<h3>{feature.title}</h3>
									</div>
									<p>{feature.copy}</p>
								</article>
							))}
						</div>
					</div>
				</section>

				<section className="workflow" aria-labelledby="workflow-heading">
					<div className="container">
						<div className="section-heading">
							<div className="section-kicker">How it works</div>
							<h2 id="workflow-heading">From invite to feed in four steps.</h2>
						</div>
						<div className="workflow-grid">
							{steps.map((step) => (
								<div key={step.step} className="workflow-card">
									<div className="workflow-step">{step.step}</div>
									<h3>{step.title}</h3>
									<p>{step.copy}</p>
								</div>
							))}
						</div>
						<div className="mid-cta">
							<p className="mid-cta-line">Your next event deserves better than a group chat.</p>
							<div className="mid-cta-actions">
								<a href="#download" className="primary-cta">
									Download Recapd free
								</a>
								<a href="#pricing" className="secondary-cta">
									See pricing
								</a>
							</div>
						</div>
					</div>
				</section>

				<section className="feature-story" aria-labelledby="story-heading">
					<div className="container story-grid">
						<div className="story-copy">
							<div className="section-kicker">The feed</div>
							<h2 id="story-heading">Browse fast. Open in full quality.</h2>
							<p>
								A quick grid to scan hundreds of shots, then tap any photo to see the original.
								Swipe to browse, save what you want to keep, and invite more guests with a QR code.
							</p>
						</div>
						<div className="story-strip">
							<img
								src="/screenshots/timeline.jpg"
								alt="Event feed with photos and videos from every guest"
								loading="lazy"
								decoding="async"
							/>
							<img
								src="/screenshots/viewer.jpg"
								alt="A wedding photo opened full screen in original quality"
								loading="lazy"
								decoding="async"
							/>
							<img
								src="/screenshots/share.jpg"
								alt="Event sharing screen with QR code and invite link"
								loading="lazy"
								decoding="async"
							/>
						</div>
					</div>
				</section>

				<section className="use-cases" aria-labelledby="usecases-heading">
					<div className="container">
						<div className="section-heading">
							<div className="section-kicker">Use cases</div>
							<h2 id="usecases-heading">Built for nights worth remembering.</h2>
						</div>
						<div className="use-case-grid">
							{useCases.map((uc) => (
								<article key={uc.label} className="use-case-card">
									<div className="use-case-label">{uc.label}</div>
									<p>{uc.copy}</p>
								</article>
							))}
						</div>
					</div>
				</section>

				<section className="pricing" id="pricing" aria-labelledby="pricing-heading">
					<div className="container">
						<div className="section-heading">
							<div className="section-kicker">Pricing</div>
							<h2 id="pricing-heading">Only the host pays. Guests are always free.</h2>
						</div>
						<div className="pricing-grid">
							<div className="pricing-card">
								<div className="pricing-head">
									<h3>Free</h3>
									<div className="pricing-price">$0</div>
								</div>
								<p className="pricing-description">
									Everything you need for a small get-together. Up to 12 people, all photos
									included.
								</p>
								<ul className="pricing-features">
									<li>Up to 12 participants</li>
									<li>Unlimited photos and videos</li>
									<li>Full-resolution downloads</li>
									<li>Albums kept 14 days after the event</li>
									<li>Video uploads up to 30 seconds</li>
								</ul>
							</div>
							<div className="pricing-card pricing-card-featured">
								<div className="pricing-badge">Launch offer</div>
								<div className="pricing-head">
									<h3>Pro</h3>
									<div className="pricing-price">
										<s className="pricing-was">$59.99</s> $39.99 <span>/ first year</span>
									</div>
								</div>
								<p className="pricing-description">
									Throwing something bigger? Only the host pays. Every guest joins free, no account
									needed.
								</p>
								<ul className="pricing-features">
									<li>Unlimited participants</li>
									<li>Unlimited photos and videos</li>
									<li>Full-resolution downloads</li>
									<li>Albums kept while Pro is active</li>
									<li>Video uploads up to 5 minutes</li>
								</ul>
							</div>
						</div>
						<div className="pricing-note">
							Launch offer: $39.99 for your first year, then $59.99/year. Or $19.99/month. Only the
							host needs Pro - every guest joins free, without creating an account.
						</div>
						<div className="mid-cta">
							<a href="#download" className="primary-cta">
								Start with the free plan
							</a>
						</div>
					</div>
				</section>

				<section className="faq" id="faq" aria-labelledby="faq-heading">
					<div className="container">
						<div className="section-heading">
							<div className="section-kicker">FAQ</div>
							<h2 id="faq-heading">Questions? Answers.</h2>
						</div>
						<div className="faq-list">
							{faqs.map((faq) => (
								<details key={faq.q} className="faq-item">
									<summary>{faq.q}</summary>
									<p>{faq.a}</p>
								</details>
							))}
						</div>
					</div>
				</section>

				<section className="final-cta" id="download" aria-labelledby="download-heading">
					<div className="container final-cta-shell">
						<div className="final-copy">
							<h2 id="download-heading">Your next event is too good to lose to a group chat.</h2>
							<p>Download Recapd, create the event, share the link. The feed builds itself.</p>
						</div>
						<div className="cta-buttons cta-buttons-large">
							<StoreBadges size="large" />
						</div>
					</div>
				</section>
			</main>

			<footer className="footer">
				<div className="container footer-content">
					<div className="footer-brand">
						<LogoLockup size={40} />
						<p className="footer-tagline">Shared event memories, built for photos and videos.</p>
					</div>
					<nav aria-label="Occasions" className="footer-links">
						<a href={`/${hub.slug}`}>All occasions</a>
						{occasions.map((occasion) => (
							<a key={occasion.slug} href={`/${occasion.slug}`} hrefLang={occasion.lang}>
								{occasion.kicker}
							</a>
						))}
					</nav>
					<nav aria-label="Footer links" className="footer-links">
						<a href="/privacy">Privacy Policy</a>
						<a href="/support">Support</a>
						<a href="/terms">Terms</a>
					</nav>
					<p className="copyright">&copy; 2026 Recapd. All rights reserved.</p>
				</div>
			</footer>
		</div>
	);
}
