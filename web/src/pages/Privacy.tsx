import { useEffect } from "react";
import { privacyPage } from "../seo";
import "../styles/Page.css";

export default function Privacy() {
	useEffect(() => {
		document.title = privacyPage.title;
	}, []);

	return (
		<div className="page-container">
			<h1>Privacy Policy</h1>
			<p className="updated">Last updated: 17 December 2026</p>

			<p>
				Recapd is a private photo sharing app for events. This page explains what we collect when
				you use the app or join an album in your browser, why we collect it and how you can delete
				it.
			</p>

			<h2>Information We Collect</h2>
			<ul>
				<li>
					<strong>Account and name:</strong> You do not sign up with an email address, phone number
					or password. The app or website creates an account for you automatically and gives it an
					ID. You choose a display name. Other people in your albums can see that name.
				</li>
				<li>
					<strong>Device identifier:</strong> The app stores an identifier for your device with your
					account. On iOS this is the vendor identifier from Apple. On Android it is the Android ID.
					If neither is available the app creates a random one. We use it to give you your account
					back on the same phone if the app loses its sign-in.
				</li>
				<li>
					<strong>Albums you create:</strong> The title, start and end time, time zone, join code
					and any details you add, such as a location, dress code, schedule or note.
				</li>
				<li>
					<strong>Photos and videos:</strong> The photos and videos you share to an album. This
					includes ones you pick from your library, ones you take with the camera inside the app and
					ones you upload from your browser. Videos you record in the app include sound. We store
					the original file and a smaller preview.
				</li>
				<li>
					<strong>Photo and video details:</strong> Capture time, upload time, file size,
					dimensions, video length and which account uploaded the file.
				</li>
				<li>
					<strong>Location inside your files:</strong> We upload your original files. A photo or
					video can carry information that your camera saved inside it, such as the place it was
					taken. People in the album can download the original file with that information. We do not
					use photo locations for any feature. Earlier versions of the app also saved the
					coordinates of photos you picked by hand or took with the camera in the app. Newer
					versions no longer save them.
				</li>
				<li>
					<strong>Usage data:</strong> When you open the app, which screens you view and actions
					such as creating an album, joining one, sharing an invite or seeing the upgrade screen.
					This is linked to your account ID. It is not anonymous.
				</li>
				<li>
					<strong>Diagnostic data:</strong> Errors, crash reports and performance data, together
					with the app version, your platform, the screen you were on and the album involved. This
					is also linked to your account ID. We filter album join codes out of this data.
				</li>
				<li>
					<strong>Purchases:</strong> If you buy Recapd Pro or an event pass, Apple or Google
					handles the payment. We never see your card details. We receive and store your plan, the
					store you bought it from, a subscription ID and when it ends.
				</li>
				<li>
					<strong>Push notification token:</strong> If you turn on notifications, we store a token
					that lets us send them to your device.
				</li>
				<li>
					<strong>Website visits:</strong> The website records page views. When you join an album in
					your browser, your session is saved in your browser's local storage so you stay signed in.
					When you open an album preview, we briefly keep a scrambled form of your IP address to
					limit abuse.
				</li>
			</ul>

			<h2>Device Permissions</h2>
			<p>Recapd asks for the following device permissions:</p>
			<ul>
				<li>
					<strong>Camera:</strong> Used to scan QR codes to join an album, and to take photos and
					videos that go into the album you have open.
				</li>
				<li>
					<strong>Microphone:</strong> Used to record sound in videos you take with the camera in
					the app.
				</li>
				<li>
					<strong>Photo Library / Media Storage:</strong> Used to find photos and videos from the
					event hours, to let you pick what to share, and to save downloaded media to your device.
					The search happens on your device. Only the photos and videos you choose to share are
					uploaded.
				</li>
				<li>
					<strong>Notifications:</strong> Used to tell you about album activity, such as a reminder
					to share your photos or a notice that the host delayed the deletion of an album.
				</li>
			</ul>
			<p>
				All permissions are optional and requested only when needed. You can change them at any time
				in your device settings.
			</p>

			<h2>How We Use Your Information</h2>
			<ul>
				<li>To run albums and show shared photos and videos to the people in them</li>
				<li>To show your display name next to what you share</li>
				<li>To recognise your account on your device</li>
				<li>To send notifications about your albums, if you turned them on</li>
				<li>To apply the limits of the free plan, Recapd Pro and event passes</li>
				<li>To find and fix errors and to understand how the app is used</li>
				<li>To protect the service against abuse</li>
			</ul>

			<h2>Who Can See Your Photos</h2>
			<p>
				Albums are protected by a join code, a link and a QR code. Anyone who has one of these can
				open the album. They can see every photo and video in it, the details of the event and the
				display names of the people who shared. People who join can also download the original
				files. Share the code only with people you want in the album.
			</p>
			<p>There is no public feed and albums are not listed anywhere.</p>

			<h2>Companies That Process Data for Us</h2>
			<p>We do not sell your personal information. We use these companies to run Recapd:</p>
			<ul>
				<li>
					<strong>Supabase:</strong> Our database, file storage and sign in. Your account, albums,
					photos, videos and diagnostic data are stored here.
				</li>
				<li>
					<strong>PostHog:</strong> Usage data from the app and page views from the website, sent to
					PostHog's EU service.
				</li>
				<li>
					<strong>Sentry:</strong> Error reports, crash reports and performance data from the app.
				</li>
				<li>
					<strong>RevenueCat:</strong> Manages purchases. It receives your account ID and your
					purchase history.
				</li>
				<li>
					<strong>Apple and Google:</strong> Process payments through the App Store and Google Play,
					and deliver push notifications.
				</li>
				<li>
					<strong>Expo:</strong> Passes push notifications on to Apple and Google. It receives your
					push token and the notification text.
				</li>
				<li>
					<strong>Vercel:</strong> Hosts the website and records page views.
				</li>
			</ul>

			<h2>How Long We Keep Things</h2>
			<ul>
				<li>
					An album is deleted automatically 14 days after the event ends. If the album was created
					after the event ended, the 14 days count from when it was created.
				</li>
				<li>The host can delay the deletion once, by 7 days, during the last 2 days.</li>
				<li>An album with an event pass is kept for 60 days after the event ends.</li>
				<li>
					Albums hosted by someone with Recapd Pro are kept while that subscription is active. After
					it ends they are deleted within about 30 days.
				</li>
				<li>
					When an album is deleted, its photos, videos, previews, event details and list of
					participants are deleted with it. This cannot be undone.
				</li>
				<li>
					Your account, display name, device identifier, push token, purchase status and the usage
					and diagnostic data linked to your account are kept until you ask us to delete them.
				</li>
			</ul>

			<h2>Deleting Your Data</h2>
			<ul>
				<li>
					<strong>A photo or video:</strong> Open it in the album and choose delete. You can delete
					what you shared yourself, in the app and in the browser.
				</li>
				<li>
					<strong>An album:</strong> The host can delete the album from the edit screen in the app.
					Everything in it is removed for everyone.
				</li>
				<li>
					<strong>Leaving an album:</strong> You can leave an album in the app. When you leave you
					choose whether to remove the photos and videos you shared or keep them in the album.
					Copies other people already saved stay with them.
				</li>
				<li>
					<strong>Your name:</strong> You can change your display name in Settings.
				</li>
				<li>
					<strong>Your account:</strong> There is no delete account button in the app yet. Email us
					and we will delete your account and the data linked to it. Reset profile in Settings only
					signs you out on that device. It does not delete what is stored on our servers.
				</li>
			</ul>
			<p>
				You can also email us to ask what we hold about you or to have it corrected. If you have a
				subscription, cancel it with Apple or Google. Deleting your account does not cancel it.
			</p>

			<h2>Changes to This Policy</h2>
			<p>When we change this policy we update this page and the date at the top.</p>

			<h2>Contact Us</h2>
			<p>
				If you have questions about this Privacy Policy, please contact us at{" "}
				<a href="mailto:support@recapd.app">support@recapd.app</a>
			</p>
		</div>
	);
}
