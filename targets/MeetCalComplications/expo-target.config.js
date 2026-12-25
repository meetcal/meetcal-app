module.exports = {
  type: 'watch-widget',
  name: 'MeetCalComplications',
  displayName: 'MeetCal',
  bundleIdentifier: '.watchkitapp.complications',
  deploymentTarget: '11.0',
  frameworks: ['SwiftUI', 'WidgetKit'],
  entitlements: {
    'com.apple.security.application-groups': ['group.com.memohnsen.meetcal']
  }
};
