#import <AppKit/AppKit.h>
#import <CoreServices/CoreServices.h>
#include <unistd.h>

static NSBundle *ContainingApplication(void) {
    // Launch Services discovers the service inside an installed app before the
    // app has ever run. Resolve that enclosing app without a saved path/config.
    NSURL *candidate = NSBundle.mainBundle.bundleURL;
    while (candidate.path.length > 1) {
        candidate = candidate.URLByDeletingLastPathComponent;
        if (![candidate.pathExtension isEqualToString:@"app"]) continue;
        NSBundle *bundle = [NSBundle bundleWithURL:candidate];
        if ([bundle.bundleIdentifier isEqualToString:@"com.batchhatch.app"] &&
            [NSFileManager.defaultManager isExecutableFileAtPath:bundle.executablePath]) return bundle;
    }
    return nil;
}

@interface BatchhatchService : NSObject
- (void)addToBatch:(NSPasteboard *)pasteboard userData:(NSString *)userData error:(NSString **)error;
@end

@implementation BatchhatchService
- (void)addToBatch:(NSPasteboard *)pasteboard userData:(NSString *)userData error:(NSString **)error {
    @try {
        NSFileManager *fm = NSFileManager.defaultManager;
        // Finder also uses the legacy filename-list flavor for Services.
        NSArray *files = [pasteboard propertyListForType:@"NSFilenamesPboardType"];
        if (![files isKindOfClass:NSArray.class]) {
            NSArray<NSURL *> *urls = [pasteboard readObjectsForClasses:@[NSURL.class]
                options:@{NSPasteboardURLReadingFileURLsOnlyKey: @YES}];
            NSMutableArray *paths = [NSMutableArray array];
            for (NSURL *url in urls) if (url.isFileURL) [paths addObject:url.path];
            files = paths;
        }
        if (files.count == 0 || files.count > 10000) {
            if (error) *error = @"Select between 1 and 10,000 files to add to batchhatch.";
            return;
        }
        for (id file in files) {
            if (![file isKindOfClass:NSString.class] || ![file isAbsolutePath] || [file length] > 32767 ||
                [file rangeOfString:[NSString stringWithFormat:@"%C", (unichar)0]].location != NSNotFound) {
                if (error) *error = @"The Finder selection contains an invalid file path.";
                return;
            }
        }
        NSURL *support = [[fm URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask].firstObject URLByAppendingPathComponent:@"batchhatch"];
        NSBundle *target = ContainingApplication();
        NSString *appPath = target.bundlePath;
        if (!target) {
            if (error) *error = @"Could not locate batchhatch. Move the complete app to Applications and try again.";
            return;
        }
        NSError *failure = nil;
        NSURL *directory = [support URLByAppendingPathComponent:@"shell-requests" isDirectory:YES];
        if (![fm createDirectoryAtURL:directory withIntermediateDirectories:YES attributes:@{NSFilePosixPermissions: @0700} error:&failure]) {
            if (error) *error = failure.localizedDescription;
            return;
        }
        NSString *token = NSUUID.UUID.UUIDString.lowercaseString;
        NSURL *request = [directory URLByAppendingPathComponent:[token stringByAppendingString:@".json"]];
        NSData *data = [NSJSONSerialization dataWithJSONObject:@{@"format": @"batchhatch-shell-selection", @"version": @1, @"files": files} options:0 error:&failure];
        if (!data || data.length > 8 * 1024 * 1024 || ![data writeToURL:request options:NSDataWritingAtomic error:&failure]) {
            if (error) *error = failure.localizedDescription ?: @"The selection is too large to send to batchhatch.";
            return;
        }
        [fm setAttributes:@{NSFilePosixPermissions: @0600} ofItemAtPath:request.path error:nil];
        // A new native app process owns this batch, including when another is
        // open. No selected path is shell code or argv. Legacy Electron builds
        // forward the token through their existing single-instance handler.
        NSTask *launch = [NSTask new];
        launch.executableURL = [NSURL fileURLWithPath:@"/usr/bin/open"];
        NSMutableDictionary *environment = [NSProcessInfo.processInfo.environment mutableCopy];
        [environment removeObjectForKey:@"ELECTRON_RUN_AS_NODE"];
        launch.environment = environment;
        launch.arguments = @[@"-n", @"-a", appPath, @"--args", [@"--shell-request=" stringByAppendingString:token]];
        if (![launch launchAndReturnError:&failure]) {
            [fm removeItemAtURL:request error:nil];
            if (error) *error = failure.localizedDescription;
            return;
        }
        [launch waitUntilExit];
        if (launch.terminationStatus != 0) {
            [fm removeItemAtURL:request error:nil];
            if (error) *error = @"Could not open batchhatch. Open the app and use Help → Refresh Finder service, then try again.";
        }
    } @catch (NSException *exception) {
        if (error) *error = @"Could not read the Finder selection. Select the files again.";
    }
}
@end

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc == 2 && strcmp(argv[1], "--refresh") == 0) {
            for (NSRunningApplication *service in [NSRunningApplication runningApplicationsWithBundleIdentifier:@"com.batchhatch.finder"])
                if (service.processIdentifier != getpid()) [service terminate];
            OSStatus status = LSRegisterURL((__bridge CFURLRef)NSBundle.mainBundle.bundleURL, true);
            if (status != noErr) { fprintf(stderr, "Could not register the Finder service (%d).\n", (int)status); return 1; }
            NSUpdateDynamicServices();
            return 0;
        }
        if (argc == 2 && strcmp(argv[1], "--app-path") == 0) {
            NSBundle *target = ContainingApplication();
            if (!target) return 1;
            puts(target.bundlePath.fileSystemRepresentation);
            return 0;
        }
        NSApplication *app = NSApplication.sharedApplication;
        [app setActivationPolicy:NSApplicationActivationPolicyProhibited];
        BatchhatchService *provider = [BatchhatchService new];
        app.servicesProvider = provider;
        NSRegisterServicesProvider(provider, @"batchhatch Finder");
        [app run];
    }
    return 0;
}
