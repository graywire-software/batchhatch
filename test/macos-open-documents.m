#import <AppKit/AppKit.h>
#import <CoreServices/CoreServices.h>

// Use Launch Services and real open-documents events, never a direct call to
// the app delegate or an argv substitute for the selected file URLs.
int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc < 4) return 2;
        NSURL *application = [NSURL fileURLWithPath:[NSString stringWithUTF8String:argv[2]]];
        if (strcmp(argv[1], "--accepts") == 0) {
            if (LSRegisterURL((__bridge CFURLRef)application, true) != noErr) return 1;
            for (int index = 3; index < argc; index++) {
                NSURL *file = [NSURL fileURLWithPath:[NSString stringWithUTF8String:argv[index]]];
                Boolean accepts = false;
                OSStatus status = LSCanURLAcceptURL((__bridge CFURLRef)file, (__bridge CFURLRef)application, kLSRolesEditor, kLSAcceptDefault, &accepts);
                if (status != noErr || !accepts) {
                    fprintf(stderr, "Launch Services rejected %s (%d).\n", argv[index], (int)status);
                    return 1;
                }
            }
            puts("Launch Services accepts all selected file types.");
            return 0;
        }
        BOOL cold = strcmp(argv[1], "--cold") == 0;
        if (!cold && strcmp(argv[1], "--warm") != 0) return 2;
        if (cold && argc < 5) return 2;
        [NSApplication sharedApplication];
        NSWorkspaceOpenConfiguration *config = [NSWorkspaceOpenConfiguration configuration];
        config.createsNewApplicationInstance = cold;
        if (cold) {
            config.arguments = @[[@"--test-script=" stringByAppendingString:[NSString stringWithUTF8String:argv[3]]]];
            config.environment = @{@"PATH": @"/usr/bin:/bin", @"HOME": NSHomeDirectory()};
        }
        NSMutableArray<NSURL *> *files = [NSMutableArray array];
        for (int index = cold ? 4 : 3; index < argc; index++)
            [files addObject:[NSURL fileURLWithPath:[NSString stringWithUTF8String:argv[index]]]];
        __block BOOL finished = NO;
        __block int result = 1;
        [NSWorkspace.sharedWorkspace openURLs:files withApplicationAtURL:application configuration:config
            completionHandler:^(NSRunningApplication *app, NSError *error) {
                if (error || ![app.bundleURL.path isEqualToString:application.path]) {
                    fprintf(stderr, "%s\n", error.localizedDescription.UTF8String ?: "Launched an unexpected app.");
                } else { printf("%d\n", app.processIdentifier); result = 0; }
                finished = YES;
            }];
        NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:30];
        while (!finished && deadline.timeIntervalSinceNow > 0)
            [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
        return result;
    }
}
