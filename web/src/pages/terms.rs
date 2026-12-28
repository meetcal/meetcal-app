use crate::pages::legal::{
    ContactEmail, DISCONTINUATION_NOTICE_DAYS, LegalContact, TERMS_CHANGE_NOTICE_DAYS,
    TERMS_EFFECTIVE_DATE,
};
use leptos::prelude::*;

#[component]
pub fn TermsPage() -> impl IntoView {
    view! {
        <TermsOfUse />
    }
}

#[component]
pub fn TermsOfUse() -> impl IntoView {
    view! {
        <article class="legal-page">
            <div>
                <h1>"Terms of Use"</h1>

                <div>
                    <p>"Effective Date: " {TERMS_EFFECTIVE_DATE}</p>

                    <h2>"1. Acceptance of Terms"</h2>

                    <p>"These Terms of Use are an agreement between you and MeetCal LLC, a North Carolina limited liability company (\"MeetCal LLC\", \"we\", or \"us\"). They cover the MeetCal mobile apps, website, command-line tool, connectors, and related services. By selecting the agreement control when you create an account or subscribe, you agree to these Terms. If you do not agree, do not use MeetCal. If you use MeetCal for a club or other organization, you confirm that you are authorized to agree for it."</p>

                    <p>"You must be at least 13 years old to create an account. If you are under 18, or under the age of majority where you live, you may use MeetCal only with the permission of a parent or legal guardian who agrees to these Terms for you."</p>

                    <h2>"2. Purpose of MeetCal"</h2>

                    <p>"MeetCal provides weightlifting meet schedules, sessions, start lists, competition results, rankings, records, and tools for saving sessions and preparing meet schedules. MeetCal does not provide live scoring, athlete registration, or official federation results. MeetCal is not affiliated with the weightlifting federations whose information it displays unless a page says otherwise."</p>

                    <h2>"3. User Responsibilities"</h2>

                    <ul>
                        <li>"You agree to use MeetCal solely for its intended purpose."</li>
                        <li>"You acknowledge that event information may change, and you should verify details with official sources."</li>
                    </ul>

                    <h2>"4. Data Collection"</h2>

                    <p>
                        "MeetCal processes account, subscription, saved-session, preference, analytics, and support information as described in our "
                        <a href="/privacy">"Privacy Policy"</a>
                        ". The Privacy Policy explains what is collected, why it is used, when it is shared with service providers, and the choices available to you."
                    </p>

                    <h2>"5. Limitation of Liability"</h2>

                    <p>"We strive to provide accurate meet schedules, but we do not guarantee completeness or accuracy. We are not responsible for any scheduling conflicts, missed events, or reliance on information provided in the app."</p>

                    <p>"Nothing in these Terms excludes or limits liability that cannot be excluded or limited under applicable law, including mandatory rights of consumers."</p>

                    <h2>"6. Modifications and Discontinuation"</h2>

                    <p>"We may update or modify MeetCal without prior notice to improve functionality or add features."</p>

                    <p>
                        "If MeetCal LLC decides to discontinue MeetCal, we will notify you by email or in the app at least "
                        {DISCONTINUATION_NOTICE_DAYS}
                        " days before the service ends. If that happens:"
                    </p>

                    <ul>
                        <li>
                            <strong>"Paid access."</strong>
                            " A subscription keeps its access until the end of the period already paid for or until the service ends, whichever comes first. A lifetime purchase provides access for as long as MeetCal LLC offers the service, so that access ends when the service ends."
                        </li>
                        <li>
                            <strong>"Refunds."</strong>
                            " If the service ends before a period you already paid for, you may request a refund under the applicable app store’s refund process, as described in Section 8."
                        </li>
                        <li>
                            <strong>"Data export."</strong>
                            " Before the service ends, you may email "
                            <ContactEmail />
                            " to ask for a copy of your account information, saved sessions, and other content you provided. After it ends, we keep or delete that information as described in the "
                            <a href="/privacy">"Privacy Policy"</a>
                            "."
                        </li>
                    </ul>

                    <p>"Nothing in this section limits any refund or other right you have under the law where you live."</p>

                    <h2>"7. Termination"</h2>

                    <p>"We reserve the right to terminate access to MeetCal at our discretion if misuse or abuse of the app occurs."</p>

                    <p>
                        "If we terminate your access, cancel any active subscription as described in Section 8, because ending access does not cancel an app store subscription. Refund requests are handled as described in Section 8. You may email "
                        <ContactEmail />
                        " to ask for a copy of the content you provided, unless the law prevents us from giving it to you."
                    </p>

                    <h2>"8. Subscriptions, Cancellation, and Refunds"</h2>

                    <p>"MeetCal offers a free version and monthly and yearly subscriptions. New purchases are made in the MeetCal mobile app through the Apple App Store or Google Play. The price, currency, and any taxes are shown before you buy. If you already have a quarterly subscription or a lifetime purchase, these Terms also apply to it."</p>

                    <p>
                        <strong>"A subscription automatically renews at the end of each billing period, which is one month, three months, or one year depending on your plan, at the price shown at purchase, and your app store account will be charged, unless you cancel before the renewal."</strong>
                        " If a free trial or introductory offer is shown, it converts to a paid subscription at the price shown unless you cancel before the trial or offer ends. A lifetime purchase is a single payment and does not renew. It provides access to MeetCal's premium features for as long as MeetCal LLC offers the service."
                    </p>

                    <p>"To cancel a subscription, open My Profile in the MeetCal app, then Customer Support, or use the subscription settings of your Apple or Google account. Cancellation stops future renewals. You keep access until the end of the period already paid for. Deleting your MeetCal account or uninstalling the app does not cancel a subscription. You can restore a purchase through the MeetCal app."</p>

                    <p>"Refund requests for purchases made through Apple or Google are handled under the applicable app store's refund process. Nothing in these Terms limits any refund or other right you have under the law where you live."</p>

                    <p>"Eligible coaches, athletes, and guardians may receive MeetCal access through a paid Atlas club plan. That included access is not a separate purchase and ends when the Atlas plan ends, as described in the Atlas Terms of Use."</p>

                    <h2>"9. Your Content"</h2>

                    <p>"You keep ownership of the notes, meet submissions, schedules, and other content you provide to MeetCal. You give MeetCal LLC a nonexclusive, worldwide, royalty-free license to host, copy, and process that content only to provide and secure MeetCal. If you submit a meet or publish a schedule, this includes publishing the information you submit for publication. You confirm that you have the rights and permissions needed to provide the content."</p>

                    <h2>"10. Acceptable Use"</h2>

                    <p>"Do not use MeetCal unlawfully, interfere with its security, access another person's account, or republish substantial portions of MeetCal's competition database for a competing service without our permission. Coaches and other users who save or enter information about athletes must have permission to do so."</p>

                    <h2>"11. Copyright Complaints"</h2>

                    <p>
                        "If you believe content on MeetCal infringes your copyright, email "
                        <ContactEmail />
                        " with the subject \"Copyright Notice\". Identify the copyrighted work and the material you want removed, include your contact information, state that you have a good-faith belief that the use is not authorized, state that the information in your notice is accurate and that you are authorized to act, and include your physical or electronic signature."
                    </p>

                    <h2>"12. Governing Law and Disputes"</h2>

                    <p>
                        "These Terms are governed by the laws of the State of North Carolina, United States, without regard to its conflict-of-law rules. Before filing a claim, you and MeetCal LLC agree to try to resolve the dispute informally by sending a written description of it to the other party; notices to MeetCal LLC may be sent to "
                        <ContactEmail />
                        ". This does not prevent either party from seeking urgent injunctive relief."
                    </p>

                    <p>"If the dispute is not resolved within 30 days, it will be brought in the state or federal courts located in Wake County, North Carolina, except that either party may bring an eligible claim in small claims court. If you are a consumer, nothing in these Terms deprives you of mandatory protections or the right to bring proceedings in the courts of your home country or state where applicable law gives you that right."</p>

                    <h2>"13. Changes to These Terms"</h2>

                    <p>
                        "We will post revised Terms with a new effective date. If a change materially affects you, we will notify you by email or in the app at least "
                        {TERMS_CHANGE_NOTICE_DAYS}
                        " days before it takes effect and, where appropriate, ask you to accept the revised Terms."
                    </p>

                    <h2>"14. Contact Information"</h2>

                    <p>
                        "For questions or concerns about these Terms of Use, contact us at "
                        <ContactEmail />
                        "."
                    </p>

                    <LegalContact />

                    <p>"By continuing to use MeetCal, you acknowledge and agree to these terms."</p>
                </div>
            </div>
        </article>
    }
}
