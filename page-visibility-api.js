// Fill Screen Anywhere: Page Visibility API override for background play.
// The manifest loads this file in the page world ("world": "MAIN") at document_start in every frame, so it runs before any script of the page.
// While background play is enabled, it makes the page believe that it is always visible and focused, so that media keeps playing in background tabs.
// This file has no access to the extension APIs or to defaults.js. content.js establishes a per-frame random event channel at document_start to send the enabled state.

(function () {
    'use strict';

    // ---- Constants -------------------------------------------------------

    // Names the one-time startup handshake events shared with content.js. Both files must use the same names.
    const BACKGROUND_PLAY_INIT_EVENT = 'fill-screen-anywhere:background-play-init';
    const BACKGROUND_PLAY_REQUEST_EVENT = 'fill-screen-anywhere:background-play-request';

    // Sets how long, in milliseconds, the override stays active while content.js has not reported a state yet.
    // If content.js never answers, the override switches itself off and closes the handshake listener after this time so that the page is never spoofed by accident.
    const STATE_TIMEOUT_MS = 3000;

    // Maps each Page Visibility property to the value that it reports while background play is enabled.
    // Only the properties that the browser really has are overridden, so that feature detection on the page keeps giving the native answer.
    const VISIBILITY_OVERRIDES = {
        hidden: false,
        webkitHidden: false,
        mozHidden: false,
        msHidden: false,
        visibilityState: 'visible',
        webkitVisibilityState: 'visible',
        mozVisibilityState: 'visible',
        msVisibilityState: 'visible',
    };

    // Lists the visibility events that are stopped before they reach the page while background play is enabled.
    const VISIBILITY_EVENTS = [
        'visibilitychange',
        'webkitvisibilitychange',
        'mozvisibilitychange',
        'msvisibilitychange',
    ];

    // Lists the window focus events that are stopped before they reach the page while background play is enabled.
    const FOCUS_EVENTS = ['blur', 'focus'];

    // Identifies the mode in which content.js has not reported the state yet. The override is active, because a tab that loads in the background must be covered from the first script.
    const MODE_UNKNOWN = 0;

    // Identifies the mode in which background play is enabled for this page.
    const MODE_ENABLED = 1;

    // Identifies the mode in which background play is disabled for this page and the browser's real values show through.
    const MODE_DISABLED = 2;

    // ---- Native references -----------------------------------------------

    // Keeps its own references to everything that is used after the page scripts start, so that a page that replaces these built-ins cannot break the override.
    const reflectApply = Reflect.apply;
    const nativeGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
    const nativeDefineProperty = Object.defineProperty;
    const NativeEvent = Event;
    const nativeSetTimeout = window.setTimeout;
    const nativeAddEventListener = EventTarget.prototype.addEventListener;
    const nativeRemoveEventListener = EventTarget.prototype.removeEventListener;
    const nativeDispatchEvent = EventTarget.prototype.dispatchEvent;
    const nativeStopImmediatePropagation = Event.prototype.stopImmediatePropagation;
    const nativePreventDefault = Event.prototype.preventDefault;
    const nativeEventTargetGetter = (nativeGetOwnPropertyDescriptor(Event.prototype, 'target') || {}).get;
    const nativeCustomEventDetailGetter = (typeof CustomEvent !== 'undefined' && CustomEvent.prototype)
        ? (nativeGetOwnPropertyDescriptor(CustomEvent.prototype, 'detail') || {}).get
        : null;

    // Keeps the native visibilityState getter, which is the only way to learn the real visibility once the getters are overridden.
    const documentProto = typeof Document !== 'undefined' && Document.prototype ? Document.prototype : null;
    const nativeVisibilityStateGetter = documentProto
        ? (nativeGetOwnPropertyDescriptor(documentProto, 'visibilityState') || {}).get
        : null;

    // ---- State -----------------------------------------------------------

    // Holds the current mode.
    let mode = MODE_UNKNOWN;

    // Holds the secret per-frame channel name received from content.js during the startup handshake.
    let stateChannel = null;

    // Tells whether the startup handshake listener is still registered.
    let handshakeOpen = false;

    // Tells whether this file is dispatching a visibility event of its own, which must reach the page.
    let emitting = false;

    // Tells whether the page currently sees the overridden values.
    function isOverriding() {
        return mode !== MODE_DISABLED;
    }

    // Reads CustomEvent.detail using the cached native getter so page tampering cannot intercept or spoof it.
    function readCustomEventDetail(event) {
        if (typeof nativeCustomEventDetailGetter !== 'function') return undefined;
        try {
            return reflectApply(nativeCustomEventDetailGetter, event, []);
        } catch (error) {
            return undefined;
        }
    }

    // Reads Event.target using the cached native getter so page tampering cannot bypass focus blocking.
    function readEventTarget(event) {
        if (typeof nativeEventTargetGetter !== 'function') return event.target;
        try {
            return reflectApply(nativeEventTargetGetter, event, []);
        } catch (error) {
            return null;
        }
    }

    // Tells whether the browser really reports the page as not visible.
    function isReallyHidden() {
        return typeof nativeVisibilityStateGetter === 'function'
            && reflectApply(nativeVisibilityStateGetter, document, []) !== 'visible';
    }

    // Dispatches a visibilitychange event that the page is allowed to see.
    function emitVisibilityChange() {
        emitting = true;
        try {
            reflectApply(nativeDispatchEvent, document, [new NativeEvent('visibilitychange', { bubbles: true })]);
        } finally {
            emitting = false;
        }
    }

    // Switches to a new mode. When this changes what the page sees while the tab is really hidden, the page is told with a visibilitychange event.
    // This repairs the page after a tab that loaded in the background turns out to have background play disabled, and after the setting is toggled.
    function setMode(nextMode) {
        if (nextMode === mode) return;
        const wasOverriding = isOverriding();
        mode = nextMode;
        if (wasOverriding !== isOverriding() && isReallyHidden()) emitVisibilityChange();
    }

    // ---- Property overrides ----------------------------------------------

    // Replaces a getter on Document.prototype with a proxy that reports the given value while the override is active.
    // The native getter always runs first, so that calls on invalid receivers still throw exactly like the native one.
    // A proxy keeps the name, the length, and the native-looking toString of the original getter.
    function overrideGetter(property, overriddenValue) {
        if (!documentProto) return;
        const descriptor = nativeGetOwnPropertyDescriptor(documentProto, property);
        if (!descriptor || typeof descriptor.get !== 'function') return;
        const getter = new Proxy(descriptor.get, {
            apply(target, thisArg, args) {
                const realValue = reflectApply(target, thisArg, args);
                return isOverriding() ? overriddenValue : realValue;
            },
        });
        try {
            nativeDefineProperty(documentProto, property, { get: getter });
        } catch (error) {
            // Leaves a non-configurable property alone.
        }
    }

    // Replaces a method on Document.prototype with a proxy that returns the given value while the override is active.
    function overrideMethod(property, overriddenValue) {
        if (!documentProto) return;
        const descriptor = nativeGetOwnPropertyDescriptor(documentProto, property);
        if (!descriptor || typeof descriptor.value !== 'function') return;
        const method = new Proxy(descriptor.value, {
            apply(target, thisArg, args) {
                const realValue = reflectApply(target, thisArg, args);
                return isOverriding() ? overriddenValue : realValue;
            },
        });
        try {
            nativeDefineProperty(documentProto, property, { value: method });
        } catch (error) {
            // Leaves a non-configurable property alone.
        }
    }

    // ---- Event blocking --------------------------------------------------

    // Stops a visibility event at the start of the capture phase, so that no page listener on the window or the document can observe it.
    function blockVisibilityEvent(event) {
        if (isOverriding() && !emitting) reflectApply(nativeStopImmediatePropagation, event, []);
    }

    // Stops a focus event that targets the window itself. Focus events that target elements pass through the window during the capture phase and must not be touched.
    function blockFocusEvent(event) {
        if (isOverriding() && readEventTarget(event) === window) {
            reflectApply(nativeStopImmediatePropagation, event, []);
        }
    }

    // ---- Communication with content.js -----------------------------------

    // Removes the one-time startup handshake listener so page scripts can never hijack or inspect the channel.
    function closeHandshake() {
        if (!handshakeOpen) return;
        handshakeOpen = false;
        reflectApply(nativeRemoveEventListener, window, [BACKGROUND_PLAY_INIT_EVENT, onHandshakeEvent, true]);
    }

    // Receives the background play state from content.js on the private per-frame channel and hides the message from the page.
    function onStateEvent(event) {
        const enabled = readCustomEventDetail(event);
        if (typeof enabled !== 'boolean') return;
        reflectApply(nativeStopImmediatePropagation, event, []);
        setMode(enabled ? MODE_ENABLED : MODE_DISABLED);
    }

    // Receives the random channel name from content.js at document_start, acknowledges receipt via preventDefault(), and switches to the private channel.
    function onHandshakeEvent(event) {
        const channel = readCustomEventDetail(event);
        if (typeof channel !== 'string' || !channel) return;
        reflectApply(nativePreventDefault, event, []);
        reflectApply(nativeStopImmediatePropagation, event, []);
        closeHandshake();
        stateChannel = channel;
        reflectApply(nativeAddEventListener, window, [stateChannel, onStateEvent, true]);
    }

    // ---- Install ---------------------------------------------------------

    for (const [property, overriddenValue] of Object.entries(VISIBILITY_OVERRIDES)) {
        overrideGetter(property, overriddenValue);
    }
    overrideMethod('hasFocus', true);

    // Registers the blockers on the window in the capture phase. They are registered before any page script runs, so they always run first.
    for (const type of VISIBILITY_EVENTS) reflectApply(nativeAddEventListener, window, [type, blockVisibilityEvent, true]);
    for (const type of FOCUS_EVENTS) reflectApply(nativeAddEventListener, window, [type, blockFocusEvent, true]);

    handshakeOpen = true;
    reflectApply(nativeAddEventListener, window, [BACKGROUND_PLAY_INIT_EVENT, onHandshakeEvent, true]);

    // Requests the handshake from content.js in case content.js already ran before this file started listening.
    reflectApply(nativeDispatchEvent, window, [new NativeEvent(BACKGROUND_PLAY_REQUEST_EVENT)]);

    // Gives up on content.js if it never reports a state, and closes the handshake listener.
    reflectApply(nativeSetTimeout, window, [() => {
        closeHandshake();
        if (mode === MODE_UNKNOWN) setMode(MODE_DISABLED);
    }, STATE_TIMEOUT_MS]);
})();
