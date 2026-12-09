// Fill Screen Anywhere: tunables, default settings, and the shared settings loader.
// The popup and the content script both load this file, so every part of the extension reads the same values.

// ---- Tunables --------------------------------------------------------

// Sets the distance, in pixels, that two fingers must travel before a pinch gesture is recognized.
const PINCH_THRESHOLD = 40;

// Sets how long, in milliseconds, two fingers must be held on the screen to toggle Remove Letterboxing.
const TWO_FINGER_HOLD_MS = 550;

// Sets the maximum distance, in pixels, either finger may drift before a pending two-finger hold is cancelled.
const TWO_FINGER_HOLD_MOVE_TOLERANCE = 20;

// Sets the length, in milliseconds, of the haptic feedback that confirms a two-finger hold on devices that support it.
const TWO_FINGER_HOLD_VIBRATION_MS = 30;

// Sets how long, in milliseconds, a fullscreen button must be held to count as a long press.
const LONG_PRESS_MS = 550;

// Sets the maximum distance, in pixels, a pointer may move before a pending long press is cancelled.
const LONG_PRESS_MOVE_TOLERANCE = 10;

// Sets how long, in milliseconds, to suppress stray release clicks after a long press triggers.
const LONG_PRESS_SUPPRESS_MS = 400;

// Sets how long, in milliseconds, ghost context menus and clicks are swallowed after each multi-finger touch event.
// It must outlast the browser's own 500 ms long-press delay, because a held pinch makes the browser report a long press that nobody made.
const GESTURE_SUPPRESS_MS = 500;

// Sets the distance, in pixels, that a finger is reported to move away when the page is told to abandon it.
// Pages clear their own long-press timers and tap checks only once a finger has moved beyond their tolerance, so this must be well above it.
const PAGE_TOUCH_ABANDON_DISTANCE = 80;

// Sets the length, in milliseconds, of the haptic feedback that confirms a long press on devices that support it.
const LONG_PRESS_VIBRATION_MS = 30;

// Sets the scale that removes letterboxing by cropping exactly one quarter of the video, which is the reciprocal of 0.75.
const LETTERBOX_SCALE = 1.333333;

// Sets the default, minimum, and maximum zoom scales for Freeform Zoom mode.
const FREEFORM_DEFAULT_ZOOM = 1.5;
const FREEFORM_MIN_ZOOM = 1;
const FREEFORM_MAX_ZOOM = 10;

// Sets the minimum pointer movement, in pixels, before a left-click drag starts panning in Freeform Zoom mode.
const FREEFORM_DRAG_THRESHOLD = 4;

// Sets how long, in milliseconds, the on-screen buttons stay visible after the last interaction.
const UI_HIDE_DELAY = 3000;

// Sets the smallest scale that counts as a real zoom. A zoom at or below this scale is disabled, and the buttons that would trigger it are hidden.
const ZOOM_THRESHOLD = 1.02;

// Sets the maximum fill-screen scale that triggers automatic fill in Auto fill mode.
const AUTO_FILL_MAX_SCALE = 1.2;

// Sets a small floating-point margin so exact 1.2x ratios are not rejected by binary rounding error.
const AUTO_FILL_EPSILON = 1e-9;

// Sets the duration, in milliseconds, of the zoom animation.
const ZOOM_DURATION_MS = 500;

// Sets the extra time, in milliseconds, to wait after the zoom animation ends before the temporary styles are restored.
const ZOOM_CLEANUP_MARGIN_MS = 50;

// Defines the CSS transition that animates the zoom.
const ZOOM_TRANSITION = `transform ${ZOOM_DURATION_MS}ms ease`;

// Defines the 3:2 aspect ratio as a number.
const RATIO_3_2 = 3 / 2;

// Defines the 16:9 aspect ratio as a number.
const RATIO_16_9 = 16 / 9;

// Defines the 2:1 aspect ratio as a number.
const RATIO_2_1 = 2 / 1;

// Defines the 5:2 aspect ratio as a number.
const RATIO_5_2 = 5 / 2;

// Sets how far a video ratio may differ from 16:9 and still count as a 16:9 video.
const ASPECT_TOLERANCE = 0.08;

// Sets the media query that identifies a device with a mouse or trackpad.
const FINE_POINTER_QUERY = '(hover: hover) and (pointer: fine)';

// Sets the smallest screen dimension, in CSS pixels, that makes a device without a fine pointer count as a large screen.
const LARGE_SCREEN_MIN_DIMENSION = 480;

// Sets the selector that matches common fullscreen toggle buttons across video players.
const FULLSCREEN_BUTTON_SELECTOR = [
    'media-fullscreen-button',
    '.art-control-fullscreen',
    '.bpx-player-ctrl-full',
    '.dplayer-full-icon',
    '.fp-fullscreen',
    '.fp-fullscreen-exit',
    '.xgplayer-fullscreen',
    '[data-a-target="player-fullscreen-button"]',
    '[data-fullscreen-button]',
    '[data-plyr="fullscreen"]',
    '[data-testid*="fullscreen" i]',
    '[data-uia*="fullscreen" i]',
    '[aria-label*="full screen" i]',
    '[aria-label*="fullscreen" i]',
    '[title*="full screen" i]',
    '[title*="fullscreen" i]',
    ':is([class*="fullscreen" i], [class*="full-screen" i], [class*="full_screen" i]):is([class*="button" i], [class*="icon" i])',
    ':is(button, [role="button"]):is([id*="fullscreen" i], [id*="full-screen" i], [id*="full_screen" i], [class*="fullscreen" i], [class*="full-screen" i], [class*="full_screen" i])',
].join(', ');

// Sets the selector for a video wrapper container that should be scaled instead of the video element directly when present.
const ZOOM_CONTAINER_SELECTOR = '.html5-video-container';

// ---- Defaults --------------------------------------------------------

// Sets the key under which the large or small screen decision is cached for the current browser session.
const LARGE_SCREEN_STORAGE_KEY = 'isLargeScreen';

// Sets the key under which the last zoom mode is stored.
const LAST_ZOOM_STORAGE_KEY = 'lastZoomMode';

// Defines the valid string values for multi-state settings, so corrupted storage never reaches the extension.
const ALLOWED_SETTING_VALUES = Object.freeze({
    mode: Object.freeze(['deny', 'allow']),
    fillMode: Object.freeze(['manual', 'auto', 'remember']),
    backgroundPlay: Object.freeze(['off', 'everywhere', 'custom']),
    longPressAction: Object.freeze(['off', 'fill', 'letterbox', 'freeform']),
});

// Defines the default settings that do not depend on the screen size.
const DEFAULT_SETTINGS = Object.freeze({
    mode: 'deny',
    allowList: [],
    denyList: [],
    fillMode: 'manual',
    backgroundPlay: 'off',
    backgroundPlayList: [],
    centerVideos: true,
    pinchGestures: true,
    zoomAnimation: true,
    limitCropAll: true,
});

// Defines the default settings that depend on the screen size. Large and small screens are treated as equals.
const SCREEN_SIZE_DEFAULTS = Object.freeze({
    large: Object.freeze({ hideButtons: false, hideCameraCutout: false, allowVerticalCrop: false, longPressAction: 'off' }),
    small: Object.freeze({ hideButtons: true, hideCameraCutout: true, allowVerticalCrop: true, longPressAction: 'freeform' }),
});

// ---- Shared settings loader ------------------------------------------

// Decides whether this device has a large screen. A device with a mouse or trackpad always counts as large.
function detectIsLargeScreen() {
    if (window.matchMedia(FINE_POINTER_QUERY).matches) return true;
    const width = window.screen.width || window.innerWidth || 0;
    const height = window.screen.height || window.innerHeight || 0;
    return Math.min(width, height) >= LARGE_SCREEN_MIN_DIMENSION;
}

// Builds a fresh, mutable copy of every default setting for the given screen size.
function buildDefaultSettings(isLargeScreen) {
    const sizeDefaults = SCREEN_SIZE_DEFAULTS[isLargeScreen ? 'large' : 'small'];
    return { ...structuredClone(DEFAULT_SETTINGS), ...sizeDefaults };
}

// Tells whether a stored value is valid for the given setting key, so that corrupted storage never reaches the extension.
function isValidSettingValue(key, value, reference) {
    if (key in ALLOWED_SETTING_VALUES) return ALLOWED_SETTING_VALUES[key].includes(value);
    if (Array.isArray(reference)) return Array.isArray(value) && value.every((item) => typeof item === 'string');
    return typeof value === typeof reference;
}

// Resolves the screen size decision for the current browser session.
// Uses session storage where available so the decision is made once per browser start and cleared automatically on restart.
function resolveIsLargeScreen(callback) {
    const sessionStorage = chrome.storage && chrome.storage.session;
    if (!sessionStorage) {
        callback(detectIsLargeScreen());
        return;
    }
    try {
        sessionStorage.get(LARGE_SCREEN_STORAGE_KEY, (result) => {
            if (chrome.runtime.lastError) {
                callback(detectIsLargeScreen());
                return;
            }
            let isLargeScreen = result && result[LARGE_SCREEN_STORAGE_KEY];
            if (typeof isLargeScreen !== 'boolean') {
                isLargeScreen = detectIsLargeScreen();
                sessionStorage.set({ [LARGE_SCREEN_STORAGE_KEY]: isLargeScreen });
            }
            callback(isLargeScreen);
        });
    } catch (error) {
        callback(detectIsLargeScreen());
    }
}

// Loads the settings from local storage and passes them to the callback together with the current session's screen size decision.
// Missing defaults are persisted once on first run so that future browser restarts with a different screen size never change saved settings.
function loadSettings(callback) {
    resolveIsLargeScreen((isLargeScreen) => {
        const settings = buildDefaultSettings(isLargeScreen);
        chrome.storage.local.get(Object.keys(settings), (result) => {
            const stored = result || {};
            const missingDefaults = {};
            for (const key of Object.keys(settings)) {
                if (isValidSettingValue(key, stored[key], settings[key])) {
                    settings[key] = stored[key];
                } else {
                    missingDefaults[key] = settings[key];
                }
            }

            if (Object.keys(missingDefaults).length > 0) {
                chrome.storage.local.set(missingDefaults);
            }

            callback(settings, isLargeScreen);
        });
    });
}
