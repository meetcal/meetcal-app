pub const NAME: &str = "MeetCal";
pub const LEGAL_NAME: &str = "MeetCal LLC";
pub const INSTAGRAM_URL: &str = "https://www.instagram.com/meetcalapp/";
pub const GITHUB_URL: &str = "https://github.com/meetcal";
pub const CONTACT_EMAIL: &str = "maddisen@meetcal.app";

pub fn contact_link() -> String {
    format!("mailto:{CONTACT_EMAIL}")
}
