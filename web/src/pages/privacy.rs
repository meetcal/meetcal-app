use crate::shared::legal::{ContactEmail, LegalContact, PRIVACY_EFFECTIVE_DATE};
use leptos::prelude::*;

#[component]
pub fn PrivacyPage() -> impl IntoView {
    view! {
        <PrivacyPolicy />
    }
}

#[component]
pub fn PrivacyPolicy() -> impl IntoView {
    view! {
        <article class="legal-page">
            <div>
                <h1>"Privacy Policy"</h1>

                <div>
                    <p>"Effective Date: " {PRIVACY_EFFECTIVE_DATE}</p>

                    <h2>"1. Overview"</h2>

                    <p>"This Privacy Policy explains how MeetCal LLC collects, uses, shares, and protects information when you use the MeetCal mobile apps, website, and related services."</p>

                    <h2>"2. Information We Collect"</h2>

                    <p>"Depending on how you use MeetCal, we may collect:"</p>

                    <ul>
                        <li>"Account information, such as your name, email address, account identifier, and authentication metadata, through Clerk."</li>
                        <li>"When you accept the Terms of Use and this Privacy Policy in the mobile app, the time you accepted them and the versions you accepted."</li>
                        <li>"Subscription information, such as product, entitlement status, renewal or expiration status, app-store platform, and transaction identifiers, through RevenueCat and Apple or Google. MeetCal does not receive your full payment-card number."</li>
                        <li>"Saved sessions, selected athletes, notes, and preferences that you choose to sync across devices."</li>
                        <li>"Usage and device information, such as pages viewed, interactions, browser or device type, operating system, approximate location derived from an IP address, and diagnostic events, through PostHog."</li>
                        <li>"Notification information in the mobile app, such as your account identifier, email address, push token, notification preferences, and membership type (free, subscription, or lifetime), through OneSignal."</li>
                        <li>"Crash and error reports from the mobile app, such as the error, the app version, and device and operating-system details, through Sentry."</li>
                        <li>"Your age group, where the law requires us to ask Apple or Google for it. We receive a range, such as 13 to 15, and never your birth date. We save it on your device, and on your account only if you are under 13 or 13 to 17."</li>
                        <li>"Messages and other information you provide when contacting us for support or exercising a privacy right."</li>
                    </ul>

                    <p>
                        <strong>"Competition information obtained from other sources."</strong>
                        " We collect information about weightlifting athletes, including youth athletes and athletes who do not have a MeetCal account, from weightlifting federations and their registration and results websites (including Sport80), meet organizers, files submitted by organizers, and archived copies of those sources. This information may include the athlete's name, federation membership identifier, age or birth year, gender, club, state weightlifting organization, weight class, body weight, adaptive status, meet sessions, entry totals, lifts, results, rankings, and records. We use it to provide start lists, schedules, results, rankings, records, and athlete competition histories, and to make that information available to Atlas and to connected tools you authorize. We may keep competition information after an athlete or user deletes a MeetCal account, because it is not part of that account."
                    </p>

                    <p>
                        "An athlete, or a parent or legal guardian of an athlete under 18, can ask us to correct or remove the athlete's competition information by emailing "
                        <ContactEmail />
                        ". Please identify the athlete and the relevant meet or page. We may ask for information reasonably needed to verify the request. If we remove the information, we will also take reasonable steps to prevent later imports from republishing it."
                    </p>

                    <p>
                        <strong>"Information submitted by organizers and users."</strong>
                        " If you submit a meet or publish a schedule, we collect the submitted details and files and any contact email you provide. We may publish the meet or schedule and the contact information you choose to include. We also store schedule drafts and searches made with the schedule builder."
                    </p>

                    <p>"We and our analytics provider may use cookies, local storage, or similar technologies to maintain sessions, remember settings, measure usage, and understand product performance."</p>

                    <p>"Website analytics are off by default. If you select Accept, we share page names and app store clicks with PostHog to improve MeetCal. We do not send search terms or sign-in codes, use tracking cookies, or record your sessions for website analytics. PostHog receives your IP address and browser headers when it processes these requests."</p>

                    <p>"We save your choice in this browser’s local storage. To change it, open Cookie Preferences in the website footer. Select Decline to stop future analytics requests from this website."</p>

                    <p>"The mobile app shares usage analytics with PostHog unless you turn them off. To stop them or turn them back on, update to the latest version of the app, open My Profile, and use Share Usage Analytics. The app keeps your choice on that device and checks it before it sends any analytics to PostHog. This choice and the website choice are separate."</p>

                    <p>"When Apple or Google tells us that you are under 18, we turn off analytics in the app, and on the website while you are signed in, and that choice is not available. We use your age group only to follow the law, and we do not share it with our analytics or messaging providers."</p>

                    <p>"Browser or device privacy controls may limit some storage or tracking, but they may not prevent all analytics collection and can affect some features."</p>

                    <h2>"3. How We Use Information"</h2>

                    <ul>
                        <li>"Provide meet schedules, competition data, saved-session syncing, and account features."</li>
                        <li>"Verify subscription access and restore purchases across supported devices."</li>
                        <li>"Operate, secure, troubleshoot, and improve MeetCal."</li>
                        <li>"Measure feature usage and understand service performance."</li>
                        <li>"Respond to support requests and send service-related communications."</li>
                        <li>"Send push notifications and in-app messages you have allowed, such as saved-session reminders and MeetCal announcements."</li>
                        <li>"Comply with legal obligations and prevent fraud, abuse, or security incidents."</li>
                    </ul>

                    <h2>"4. Subscriptions and Payments"</h2>

                    <p>"New subscriptions and subscription changes are available only through the MeetCal mobile app. Apple App Store or Google Play processes the purchase, and RevenueCat helps MeetCal confirm the resulting entitlement. Cancellation, billing, refunds, and payment-method controls are governed by the applicable app store."</p>

                    <h2>"5. When We Share Information"</h2>

                    <p>"We do not sell personal information. We share information only as needed with service providers that operate MeetCal, including:"</p>

                    <ul>
                        <li>"Clerk, for authentication and account management."</li>
                        <li>"RevenueCat, Apple, and Google, for subscriptions, entitlements, and purchase restoration. We send RevenueCat your account identifier, email address, and OneSignal identifier to connect your subscription with your account and notifications."</li>
                        <li>"PostHog, for product analytics and diagnostics."</li>
                        <li>"OneSignal, for push notifications, in-app messages, and email."</li>
                        <li>"Sentry, for crash and error diagnostics."</li>
                        <li>"Convex, for database, file storage, and backend processing."</li>
                        <li>"Vercel, for website hosting and website request logs."</li>
                        <li>"Cloudflare, for security checks that protect the website against automated abuse."</li>
                        <li>"Atlas, another service operated by MeetCal LLC, to provide competition information and the MeetCal access included with paid Atlas plans."</li>
                        <li>"Connected apps, the MeetCal command-line tool, and Siri, when you authorize them, within the access you grant."</li>
                    </ul>

                    <p>"We may also disclose information when required by law, to protect users or the service, in connection with a business transaction, or with your direction or consent. Providers process information under their own terms and privacy commitments."</p>

                    <h2>"6. Device Permissions"</h2>

                    <p>"If you choose to add an event to your device calendar, MeetCal requests the permission needed to complete that action. Calendar data is handled on your device unless a feature clearly tells you otherwise."</p>

                    <p>"The mobile app asks for permission to send notifications. If you allow them, OneSignal delivers them to your device. You can turn notifications off in the app’s notification settings or in your device settings."</p>

                    <p>"You can change permissions in your device settings at any time."</p>

                    <h2>"7. Retention"</h2>

                    <p>"We retain account, subscription, saved-session, preference, support, and analytics information only for as long as reasonably necessary to provide the service, meet legal or accounting obligations, resolve disputes, enforce agreements, and protect the service. Retention periods vary by data type and provider. We may retain de-identified or aggregated information that no longer identifies you."</p>

                    <h2>"8. Security"</h2>

                    <p>"We use reasonable administrative, technical, and organizational safeguards designed to protect information. No online service can guarantee absolute security, so please use a strong account password and protect access to your devices and email account."</p>

                    <h2>"9. Your Choices and Rights"</h2>

                    <p>"Depending on your location, you may have the right to request access to, correction of, deletion of, or a copy of your personal information, or to object to or restrict certain processing. You may also:"</p>

                    <ul>
                        <li>"Update available account information through the account profile."</li>
                        <li>"Turn off website analytics in Cookie Preferences, or mobile app analytics with Share Usage Analytics in My Profile."</li>
                        <li>"Use available browser or device privacy controls, understanding that they may not prevent every analytics event."</li>
                        <li>"Manage or cancel a subscription through the MeetCal app and the applicable app store."</li>
                        <li>"Delete your account in the MeetCal app: open My Profile, then Delete Your Account. Deleting an account does not cancel an app-store subscription, so the app first offers to open your subscription settings."</li>
                        <li>"Contact us to request account or synced-data deletion."</li>
                    </ul>

                    <p>"We may need to verify your identity before completing a request. You may appeal a denied request by replying to our response."</p>

                    <p>
                        "MeetCal and Atlas share one sign-in. Deleting your account in MeetCal deletes that shared sign-in and affects your Atlas account. If you also use Atlas, delete your account from Atlas first, or email "
                        <ContactEmail />
                        ", so that your Atlas data is deleted as described in the Atlas Privacy Policy. Deleting your MeetCal account does not remove competition information that we obtained from federations or meet organizers; you can request removal of that information separately. You can request deletion without reinstalling the app by emailing "
                        <ContactEmail />
                        " with the subject \"Delete my MeetCal account\"."
                    </p>

                    <h2>"10. Children’s Privacy"</h2>

                    <p>"You must be at least 13 years old to have a MeetCal account or subscription. Children under 13 can see public meet schedules and start lists without an account. When Apple or Google tells us that a person is under 13, the app does not let them sign in, and turns off analytics and push notifications. An account that belongs to a child under 13 is blocked in the app and on the website until it is deleted or a parent or legal guardian shows us that the age is wrong."</p>

                    <p>
                        "Competition information described in Section 2 may include children under 13. A parent or legal guardian may email "
                        <ContactEmail />
                        " to ask what information we hold about their child, to review it, or to have it deleted. If we learn that we collected personal information from a child under 13 without required parental consent, we will delete it."
                    </p>

                    <h2>"11. International Processing"</h2>

                    <p>"MeetCal and its providers may process information in the United States and other countries. Those locations may have different data-protection laws than your location."</p>

                    <h2>"12. Marketing Communications"</h2>

                    <p>
                        "We send marketing email and promotional notifications about MeetCal and Atlas only where we have your consent or another permission allowed by law. For recipients in Canada, we send commercial electronic messages with express or implied consent as required by Canada's anti-spam law. You can unsubscribe using the link in any marketing email, by changing notification settings, or by emailing "
                        <ContactEmail />
                        ". We do not send marketing email to an account that Apple or Google tells us belongs to someone under 18. We will still send messages needed to operate your account, such as sign-in, security, and billing messages."
                    </p>

                    <h2>"13. Users in Canada"</h2>

                    <p>
                        "If you are in Canada, you may request access to or correction of your personal information and withdraw consent to further collection, use, or disclosure, subject to legal or contractual restrictions, by contacting our privacy officer at "
                        <ContactEmail />
                        ". Your information is processed in the United States and may be accessible to courts, law enforcement, and national security authorities there. We use contractual and other measures to protect information handled by service providers. If you are not satisfied with our response, you may complain to the Office of the Privacy Commissioner of Canada or the applicable provincial privacy regulator."
                    </p>

                    <h2>"14. Changes to This Policy"</h2>

                    <p>"We may update this policy as MeetCal changes. We will post the revised policy with a new effective date and provide additional notice when required by law."</p>

                    <h2>"15. Contact Us"</h2>

                    <p>
                        "For privacy questions or requests, contact MeetCal LLC at "
                        <ContactEmail />
                        "."
                    </p>

                    <LegalContact />
                </div>
            </div>
        </article>
    }
}
