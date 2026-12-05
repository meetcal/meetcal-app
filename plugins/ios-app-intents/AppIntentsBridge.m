#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(AppIntentsBridge, NSObject)

RCT_EXTERN_METHOD(reindexAppEntities:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

@end
