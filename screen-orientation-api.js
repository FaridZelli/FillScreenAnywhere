// Fill Screen Anywhere: Screen Orientation API override for Auto-rotate all videos.
// The manifest loads this file in the page world ("world": "MAIN") at document_start in every frame, so it runs before any script of the page.
// While Auto-rotate all videos is enabled, it blocks page-initiated orientation locks without touching fullscreen, playback, or browser-level orientation handling.
// This file has no access to the extension APIs or to defaults.js. content.js establishes a private per-frame event channel at document_start to report the enabled state.

(function () {
    'use strict';

    // ---- Constants -------------------------------------------------------

    // Names the one-time startup handshake events shared with content.js. Both files must use the same names.
    const AUTO_ROTATE_INIT_EVENT = 'fill-screen-anywhere:auto-rotate-init';
    const AUTO_ROTATE_REQUEST_EVENT = 'fill-screen-anywhere:auto-rotate-request';

    // Sets how long, in milliseconds, to wait for content.js before closing the handshake listener and locking into disabled mode.
    const HANDSHAKE_TIMEOUT_MS = 3000;

    // Lists the legacy synchronous Screen.prototype methods that lock orientation and return a boolean.
    const LEGACY_LOCK_METHODS = [
        'lockOrientation',
        'mozLockOrientation',
        'msLockOrientation',
        'webkitLockOrientation',
    ];

    // Lists the legacy Screen.prototype methods that release an orientation lock.
    const LEGACY_UNLOCK_METHODS = [
        'unlockOrientation',
        'mozUnlockOrientation',
        'msUnlockOrientation',
        'webkitUnlockOrientation',
    ];

    // Identifies the startup mode before content.js has reported a state. Fails closed so disabled users and unmatched frames are never blocked.
    const MODE_UNKNOWN = 0;

    // Identifies the mode in which Auto-rotate all videos is enabled on this page.
    const MODE_ENABLED = 1;

    // Identifies the mode in which Auto-rotate all videos is disabled on this page and native orientation locks work normally.
    const MODE_DISABLED = 2;

    // ---- Native references -----------------------------------------------

    // Caches all built-ins at document_start before page scripts run, so page monkey-patching cannot break or bypass the override.
    const reflectApply = Reflect.apply;
    const nativeGetPrototypeOf = Object.getPrototypeOf;
    const nativeGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
    const nativeDefineProperty = Object.defineProperty;

    const NativeEvent = Event;
    const NativePromise = Promise;
    const nativePromiseThen = Promise.prototype.then;
    const nativeSetTimeout = window.setTimeout;
    const nativeAddEventListener = EventTarget.prototype.addEventListener;
    const nativeRemoveEventListener = EventTarget.prototype.removeEventListener;
    const nativeDispatchEvent = EventTarget.prototype.dispatchEvent;
    const nativeStopImmediatePropagation = Event.prototype.stopImmediatePropagation;
    const nativePreventDefault = Event.prototype.preventDefault;

    // Derives an interface prototype from a live object first, falling back to the global interface without relying on typeof === 'function'.
    function getProto(instance, globalName) {
        try {
            if (instance && typeof instance === 'object') return nativeGetPrototypeOf(instance);
        } catch (error) {
            // Falls back to the global interface prototype below.
        }
        try {
            const iface = window[globalName];
            return iface && typeof iface.prototype === 'object' ? iface.prototype : null;
        } catch (error) {
            return null;
        }
    }

    // Reads a native getter function directly from a prototype, or returns null when absent.
    function getGetter(proto, prop) {
        if (!proto) return null;
        const descriptor = nativeGetOwnPropertyDescriptor(proto, prop);
        return descriptor && typeof descriptor.get === 'function' ? descriptor.get : null;
    }

    // Caches the [SameObject] window.screen and screen.orientation singletons at document_start inside try/catch to defeat later property shadowing and avoid throws in restricted frames.
    let initialScreen = null;
    let initialOrientation = null;
    try {
        initialScreen = window.screen || null;
        initialOrientation = (initialScreen && initialScreen.orientation) || null;
    } catch (error) {
        initialScreen = null;
        initialOrientation = null;
    }

    const screenProto = getProto(initialScreen, 'Screen');
    const orientationProto = getProto(initialOrientation, 'ScreenOrientation');

    // Caches the native CustomEvent.prototype.detail getter so page tampering cannot intercept or spoof state updates.
    const customEventDetailGetter = getGetter(getProto(null, 'CustomEvent'), 'detail');

    // Caches native WebIDL attribute getters used for cross-realm brand checking without instanceof or Symbol.hasInstance.
    const orientationBrandGetter = getGetter(orientationProto, 'type') || getGetter(orientationProto, 'angle');
    const screenBrandGetter = getGetter(screenProto, 'width') || getGetter(screenProto, 'height') || getGetter(screenProto, 'availWidth');

    // Caches the native unlock methods so locks acquired before settings loaded can still be released cleanly.
    const nativeUnlock = orientationProto
        ? (nativeGetOwnPropertyDescriptor(orientationProto, 'unlock') || {}).value
        : null;

    const nativeLegacyUnlocks = [];
    if (screenProto) {
        for (let i = 0; i < LEGACY_UNLOCK_METHODS.length; i++) {
            const fn = (nativeGetOwnPropertyDescriptor(screenProto, LEGACY_UNLOCK_METHODS[i]) || {}).value;
            if (typeof fn === 'function') nativeLegacyUnlocks[nativeLegacyUnlocks.length] = fn;
        }
    }

    // ---- State and helpers -----------------------------------------------

    // Holds the current override mode.
    let mode = MODE_UNKNOWN;

    // Tells whether the one-time startup handshake listener is still registered.
    let handshakeOpen = false;

    // Tells whether page orientation locks should currently be blocked. Fails closed during MODE_UNKNOWN.
    function isOverriding() {
        return mode === MODE_ENABLED;
    }

    // Reads CustomEvent.detail through the cached native getter.
    function readEventDetail(event) {
        if (!customEventDetailGetter) return undefined;
        try {
            return reflectApply(customEventDetailGetter, event, []);
        } catch (error) {
            return undefined;
        }
    }

    // Performs a native WebIDL brand check by invoking a cached attribute getter.
    // Works across realms (e.g. iframes), rejects fake prototypes like Object.create(ScreenOrientation.prototype), and ignores Symbol.hasInstance tampering.
    function hasBrand(brandGetter, value) {
        if (!brandGetter || !value || (typeof value !== 'object' && typeof value !== 'function')) return false;
        try {
            reflectApply(brandGetter, value, []);
            return true;
        } catch (error) {
            return false;
        }
    }

    // Releases any existing orientation lock using cached native APIs and references.
    // Accepts an optional cross-realm ScreenOrientation target when unlocking a startup lock retroactively.
    function unlockOrientation(targetOrientation = null) {
        if (typeof nativeUnlock === 'function') {
            if (targetOrientation) {
                try {
                    reflectApply(nativeUnlock, targetOrientation, []);
                } catch (error) {
                    // Ignores NotSupportedError or detached-frame errors.
                }
            }
            if (initialOrientation && initialOrientation !== targetOrientation) {
                try {
                    reflectApply(nativeUnlock, initialOrientation, []);
                } catch (error) {
                    // Ignores NotSupportedError or detached-frame errors.
                }
            }
        }

        if (initialScreen && nativeLegacyUnlocks.length > 0) {
            for (let i = 0; i < nativeLegacyUnlocks.length; i++) {
                try {
                    reflectApply(nativeLegacyUnlocks[i], initialScreen, []);
                } catch (error) {
                    // Ignores unsupported legacy unlock errors.
                }
            }
        }
    }

    // Switches to a new mode. Enabling immediately releases any lock the page acquired before settings arrived.
    function setMode(nextMode) {
        if (nextMode === mode) return;
        mode = nextMode;
        if (mode === MODE_ENABLED) unlockOrientation();
    }

    // ---- Method overrides ------------------------------------------------

    // Replaces ScreenOrientation.prototype.lock with a proxy that resolves cleanly without locking while enabled.
    // Invalid receivers always delegate to the native method so they reject identically to the native API.
    // Calls made during MODE_UNKNOWN run natively, but hook the returned promise to unlock retroactively if content.js subsequently enables the override.
    function installStandardOverride() {
        if (!orientationProto) return;
        const descriptor = nativeGetOwnPropertyDescriptor(orientationProto, 'lock');
        if (!descriptor || typeof descriptor.value !== 'function') return;

        const lockProxy = new Proxy(descriptor.value, {
            apply(target, thisArg, args) {
                if (!hasBrand(orientationBrandGetter, thisArg)) {
                    return reflectApply(target, thisArg, args);
                }
                if (isOverriding()) {
                    return new NativePromise((resolve) => resolve(undefined));
                }
                const result = reflectApply(target, thisArg, args);
                if (mode === MODE_UNKNOWN && result && typeof nativePromiseThen === 'function') {
                    try {
                        reflectApply(nativePromiseThen, result, [
                            () => {
                                if (isOverriding()) unlockOrientation(thisArg);
                            },
                            () => {},
                        ]);
                    } catch (error) {
                        // Ignores non-Promise return values.
                    }
                }
                return result;
            },
        });

        try {
            nativeDefineProperty(orientationProto, 'lock', { value: lockProxy });
        } catch (error) {
            // Leaves a non-configurable property alone.
        }
    }

    // Replaces legacy Screen.prototype.*LockOrientation methods with proxies that return true without locking while enabled.
    function installLegacyOverrides() {
        if (!screenProto) return;
        for (let i = 0; i < LEGACY_LOCK_METHODS.length; i++) {
            const name = LEGACY_LOCK_METHODS[i];
            const descriptor = nativeGetOwnPropertyDescriptor(screenProto, name);
            if (!descriptor || typeof descriptor.value !== 'function') continue;

            const lockProxy = new Proxy(descriptor.value, {
                apply(target, thisArg, args) {
                    if (!isOverriding() || !hasBrand(screenBrandGetter, thisArg)) {
                        return reflectApply(target, thisArg, args);
                    }
                    return true;
                },
            });

            try {
                nativeDefineProperty(screenProto, name, { value: lockProxy });
            } catch (error) {
                // Leaves a non-configurable property alone.
            }
        }
    }

    // ---- Communication with content.js -----------------------------------

    // Removes the one-time startup handshake listener so page scripts can never hijack or observe the channel.
    function closeHandshake() {
        if (!handshakeOpen) return;
        handshakeOpen = false;
        reflectApply(nativeRemoveEventListener, window, [AUTO_ROTATE_INIT_EVENT, onHandshakeEvent, true]);
    }

    // Receives the auto-rotate state from content.js on the private per-frame channel and hides the event from the page.
    function onStateEvent(event) {
        const enabled = readEventDetail(event);
        if (typeof enabled !== 'boolean') return;
        reflectApply(nativeStopImmediatePropagation, event, []);
        setMode(enabled ? MODE_ENABLED : MODE_DISABLED);
    }

    // Receives the random channel name from content.js at document_start, acknowledges receipt via preventDefault(), and switches to the private channel.
    function onHandshakeEvent(event) {
        const channel = readEventDetail(event);
        if (typeof channel !== 'string' || !channel) return;
        reflectApply(nativePreventDefault, event, []);
        reflectApply(nativeStopImmediatePropagation, event, []);
        closeHandshake();
        reflectApply(nativeAddEventListener, window, [channel, onStateEvent, true]);
    }

    // ---- Install ---------------------------------------------------------

    installStandardOverride();
    installLegacyOverrides();

    handshakeOpen = true;
    reflectApply(nativeAddEventListener, window, [AUTO_ROTATE_INIT_EVENT, onHandshakeEvent, true]);

    // Requests the handshake from content.js in case content.js already ran before this file started listening.
    reflectApply(nativeDispatchEvent, window, [new NativeEvent(AUTO_ROTATE_REQUEST_EVENT)]);

    // Closes the handshake listener and locks into disabled mode if content.js never runs in this frame.
    reflectApply(nativeSetTimeout, window, [() => {
        closeHandshake();
        if (mode === MODE_UNKNOWN) setMode(MODE_DISABLED);
    }, HANDSHAKE_TIMEOUT_MS]);
})();
