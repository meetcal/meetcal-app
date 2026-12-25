module.exports = {
  type: 'watch',
  name: 'MeetCalWatch',
  displayName: 'MeetCal',
  bundleIdentifier: '.watchkitapp',
  deploymentTarget: '11.0',
  icon: '../../assets/images/MeetCal.png',
  frameworks: ['SwiftUI', 'WatchConnectivity', 'WidgetKit'],
  entitlements: {
    'com.apple.security.application-groups': ['group.com.memohnsen.meetcal']
  }
};
