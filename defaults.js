// Fill Screen Anywhere: shared constants, default settings, keyboard shortcut helpers, and the settings loader.
// The popup and the content script both load this file, so every part of the extension reads the same values.
// The only exceptions are page-visibility-api.js and screen-orientation-api.js, which run in the page world and cannot reach the extension world.

// ---- Tunables: touch gestures and long presses ------------------------

// Sets the distance, in pixels, by which two fingers must spread apart or pinch together before a pinch gesture is recognized.
const PINCH_THRESHOLD = 60;

// Sets the additional distance, in pixels, required for each subsequent zoom step within the same continuous pinch.
const PINCH_REPEAT_THRESHOLD = 120;

// Sets how long, in milliseconds, a fullscreen button, two fingers on the screen, or the keyboard shortcut must be held to count as a long press.
const LONG_PRESS_MS = 400;

// Sets the maximum distance, in pixels, that a pointer may move before a pending long press on a fullscreen button is cancelled.
const LONG_PRESS_MOVE_TOLERANCE = 10;

// Sets the maximum distance, in pixels, that either finger may drift before a pending two-finger hold is cancelled.
const TWO_FINGER_HOLD_MOVE_TOLERANCE = 20;

// Sets the length, in milliseconds, of the haptic feedback that confirms a long press or a two-finger hold on devices that support it.
const LONG_PRESS_VIBRATION_MS = 30;

// Sets how long, in milliseconds, stray release events and clicks are suppressed after a long press on a fullscreen button triggers.
const LONG_PRESS_SUPPRESS_MS = 400;

// Sets how long, in milliseconds, ghost context menus and clicks are swallowed after each multi-finger touch event.
// It spans the browser's own 500 ms long-press delay, because a pinch that stops moving makes the browser report a long press that nobody made.
// A two-finger press that is held still is also covered by its pending two-finger hold.
const GESTURE_SUPPRESS_MS = 500;

// Sets the distance, in pixels, that a finger is reported to move away when the page is told to abandon it.
// Pages clear their own long-press timers and tap checks only once a finger has moved beyond their tolerance, so this must be well above it.
const PAGE_TOUCH_ABANDON_DISTANCE = 80;

// ---- Tunables: zoom --------------------------------------------------

// Sets the smallest scale that counts as a real zoom, and the smallest ratio that keeps two Fill Screen levels apart.
// A zoom at or below this scale is disabled, and the buttons that would trigger it are hidden.
// Of two Fill Screen levels whose scales are within this ratio of each other, the less zoomed-in one is skipped.
const ZOOM_THRESHOLD = 1.02;

// Sets the aspect ratio tolerance used to detect 16:9 videos for letterboxed 21:9 zoom levels.
const ASPECT_RATIO_TOLERANCE = 0.08;

// Sets the default, minimum, and maximum scales of Freeform Zoom.
const FREEFORM_DEFAULT_ZOOM = 1.5;
const FREEFORM_MIN_ZOOM = 1;
const FREEFORM_MAX_ZOOM = 10;

// Sets the minimum pointer movement, in pixels, before a left-click drag starts panning in Freeform Zoom.
const FREEFORM_DRAG_THRESHOLD = 4;

// Sets how long, in milliseconds, the click that ends a Freeform Zoom drag is suppressed, so that the player does not read the drag as a click.
const FREEFORM_DRAG_CLICK_SUPPRESS_MS = 200;

// Sets the largest scale of the first Fill Screen level that Auto Fill still applies automatically.
const AUTO_FILL_MAX_SCALE = 1.2;

// Sets a small floating-point margin so that a scale of exactly AUTO_FILL_MAX_SCALE is not rejected because of binary rounding errors.
const AUTO_FILL_EPSILON = 1e-9;

// Sets the duration, in milliseconds, of the zoom animation.
const ZOOM_DURATION_MS = 500;

// Sets the extra time, in milliseconds, to wait after the zoom animation ends before the temporary styles are restored.
const ZOOM_CLEANUP_MARGIN_MS = 50;

// Defines the CSS transition that animates the zoom.
const ZOOM_TRANSITION = ['transform', 'scale', 'translate'].map((property) => `${property} ${ZOOM_DURATION_MS}ms ease`).join(', ');

// ---- Tunables: on-screen buttons -------------------------------------

// Sets how long, in milliseconds, the on-screen buttons stay visible after the last interaction.
const BUTTON_HIDE_DELAY_MS = 2000;

// Sets the opacity of an on-screen control that is not highlighted, and the opacity while the pointer or keyboard focus is on it or while it is dragged.
const CONTROL_IDLE_OPACITY = '0.5';
const CONTROL_ACTIVE_OPACITY = '1';

// Sets the fade duration, in milliseconds, for on-screen controls and their container.
const CONTROL_FADE_MS = 200;

// ---- Page detection --------------------------------------------------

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

// Sets the selector of a video wrapper that is scaled instead of the video element itself when present.
const ZOOM_CONTAINER_SELECTOR = '.html5-video-container';

// ---- Long-press actions ----------------------------------------------

// Names the zoom actions that the long-press setting can select: cycling through the Fill Screen levels, and toggling Freeform Zoom.
// The long-press setting stores these values, so they must never change.
const ACTION_FILL_SCREEN = 'fill';
const ACTION_FREEFORM_ZOOM = 'freeform';

// ---- Keyboard shortcut -----------------------------------------------

// Lists the modifier flags of a keyboard shortcut. A shortcut is stored as { code, ctrl, alt, shift, meta }.
// Its code is the KeyboardEvent.code of the main key, which names the physical key and therefore does not depend on the keyboard layout.
const SHORTCUT_MODIFIERS = Object.freeze(['ctrl', 'alt', 'shift', 'meta']);

// Lists the modifier flags of which a shortcut needs at least one, so that it never takes over a key that is typed on its own or with Shift alone.
const SHORTCUT_REQUIRED_MODIFIERS = Object.freeze(['ctrl', 'alt', 'meta']);

// ---- Storage keys ----------------------------------------------------

// Sets the key under which the large or small screen decision is cached for the current browser session.
const LARGE_SCREEN_STORAGE_KEY = 'isLargeScreen';

// Sets the key under which Remember mode stores the aspect ratio of the last video and its Fill Screen level.
const REMEMBERED_FILL_STORAGE_KEY = 'rememberedFill';

// ---- Default settings ------------------------------------------------

// Defines the valid string values of the multi-state settings, so that corrupted or outdated storage never reaches the extension.
const ALLOWED_SETTING_VALUES = Object.freeze({
    mode: Object.freeze(['deny', 'allow']),
    fillMode: Object.freeze(['manual', 'auto', 'remember']),
    backgroundPlay: Object.freeze(['off', 'everywhere', 'custom']),
    longPressAction: Object.freeze(['off', ACTION_FILL_SCREEN, ACTION_FREEFORM_ZOOM]),
});

// Defines the default settings that do not depend on the screen size.
const DEFAULT_SETTINGS = Object.freeze({
    mode: 'deny',
    allowList: [],
    denyList: [],
    fillMode: 'manual',
    backgroundPlay: 'off',
    backgroundPlayList: [],
    shortcut: Object.freeze({ code: 'KeyF', ctrl: true, alt: false, shift: true, meta: false }),
    centerVideos: true,
    rotateVideos: true,
    pinchGestures: true,
    zoomAnimation: true,
    moreCropLevels: true,
});

// Defines the default settings that depend on the screen size. Large and small screens are treated as equals.
const SCREEN_SIZE_DEFAULTS = Object.freeze({
    large: Object.freeze({ hideButtons: false, hideCameraCutout: false, longPressAction: 'off' }),
    small: Object.freeze({ hideButtons: true, hideCameraCutout: true, longPressAction: ACTION_FILL_SCREEN }),
});

// ---- Keyboard shortcut helpers ---------------------------------------

// Returns the shortcut that a key event represents.
function getShortcutFromEvent(event) {
    return { code: event.code, ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, meta: event.metaKey };
}

// Tells whether two shortcuts have the same main key and exactly the same modifiers.
function isSameShortcut(a, b) {
    return a.code === b.code && SHORTCUT_MODIFIERS.every((modifier) => a[modifier] === b[modifier]);
}

// Tells whether a shortcut holds at least one of the required modifiers.
function hasRequiredModifier(shortcut) {
    return SHORTCUT_REQUIRED_MODIFIERS.some((modifier) => shortcut[modifier]);
}

// Tells whether a stored value is a complete and valid shortcut.
function isValidShortcut(value) {
    return Boolean(value) && typeof value === 'object'
    && typeof value.code === 'string' && value.code !== ''
    && SHORTCUT_MODIFIERS.every((modifier) => typeof value[modifier] === 'boolean')
    && hasRequiredModifier(value);
}

// ---- Settings loader -------------------------------------------------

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
// The shortcut may also be null, which means that no keyboard shortcut is set.
function isValidSettingValue(key, value, reference) {
    if (key in ALLOWED_SETTING_VALUES) return ALLOWED_SETTING_VALUES[key].includes(value);
    if (key === 'shortcut') return value === null || isValidShortcut(value);
    if (Array.isArray(reference)) return Array.isArray(value) && value.every((item) => typeof item === 'string');
    return typeof value === typeof reference;
}

// Resolves the screen size decision for the current browser session.
// It uses session storage where available, so that the decision is made once per browser start and cleared automatically on restart.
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

// Loads the settings from local storage and passes them to the callback, together with the screen size decision of the current session.
// Missing or invalid values are replaced by their defaults, which are persisted once, so that a later browser start with a different screen size never changes saved settings.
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
