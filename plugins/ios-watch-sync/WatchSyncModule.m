#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>

@interface RCT_EXTERN_MODULE(WatchSync, RCTEventEmitter)

RCT_EXTERN_METHOD(updateSnapshot:(NSString *)snapshot)

RCT_EXTERN_METHOD(receivedChanges:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

@end
