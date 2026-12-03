#import <AppKit/AppKit.h>
#import <CoreServices/CoreServices.h>
int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc < 2) return 2;
        if (argc == 3 && strcmp(argv[1], "--register") == 0) {
            NSURL *service = [NSURL fileURLWithPath:[NSString stringWithUTF8String:argv[2]]];
            OSStatus status = LSRegisterURL((__bridge CFURLRef)service, true);
            NSUpdateDynamicServices();
            return status == noErr ? 0 : 1;
        }
        if (argc == 3 && (strcmp(argv[1], "--running") == 0 || strcmp(argv[1], "--quit") == 0)) {
            NSString *executable = [NSString stringWithUTF8String:argv[2]];
            NSMutableArray *pids = [NSMutableArray array];
            for (NSRunningApplication *app in [NSRunningApplication runningApplicationsWithBundleIdentifier:@"com.batchhatch.app"]) {
                if ([app.executableURL.path isEqualToString:executable]) {
                    [pids addObject:@(app.processIdentifier)];
                    if (strcmp(argv[1], "--quit") == 0) [app terminate];
                }
            }
            NSData *data = [NSJSONSerialization dataWithJSONObject:pids options:0 error:nil];
            puts([[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding].UTF8String);
            return 0;
        }
        [NSApplication sharedApplication];
        NSPasteboard *pasteboard = [NSPasteboard pasteboardWithUniqueName];
        NSMutableArray *files = [NSMutableArray array];
        BOOL legacy = strcmp(argv[1], "--legacy") == 0;
        for (int index = legacy ? 2 : 1; index < argc; index++) {
            NSString *file = [NSString stringWithUTF8String:argv[index]];
            [files addObject:legacy ? (id)file : [NSURL fileURLWithPath:file]];
        }
        if (legacy) [pasteboard setPropertyList:files forType:@"NSFilenamesPboardType"];
        else [pasteboard writeObjects:files];
        BOOL ok = NSPerformService(@"Add to batch", pasteboard);
        // Services with no return data dispatch asynchronously. Keep the
        // pasteboard owner alive while the provider starts and reads the files.
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:3]];
        [pasteboard releaseGlobally];
        if (!ok) { fprintf(stderr, "macOS did not dispatch Add to batch. Check service registration.\n"); return 1; }
        printf("macOS Services dispatched %lu files.\n", (unsigned long)files.count);
        return 0;
    }
}
