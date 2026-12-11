// Fill Screen Anywhere: content script.
// It runs in the extension world of every frame and relies on the constants and functions from defaults.js.
// The background play logic lives in page-visibility-api.js, which runs in the page world. This file only exposes whether background play is enabled.

(function () {
    'use strict';

    // ---- Background play bridge ------------------------------------------

    // Names the custom event that carries the background play state to page-visibility-api.js. Both files must use the same name.
    const BACKGROUND_PLAY_STATE_EVENT = 'fill-screen-anywhere:background-play';

    // Names the custom event that page-visibility-api.js dispatches to ask for the current state. Both files must use the same name.
    const BACKGROUND_PLAY_REQUEST_EVENT = 'fill-screen-anywhere:background-play-request';

    // Holds whether background play is enabled for this site, or null until the settings have loaded.
    let backgroundPlayEnabled = null;

    // Sends the background play state to the page world. Nothing is sent before the settings have loaded.
    function sendBackgroundPlayState() {
        if (backgroundPlayEnabled === null) return;
        window.dispatchEvent(new CustomEvent(BACKGROUND_PLAY_STATE_EVENT, { detail: backgroundPlayEnabled }));
    }

    // ---- Constants -------------------------------------------------------

    // Identifies the zoom mode in which the video shows at its natural size.
    // The zoom mode values are stored under LAST_ZOOM_STORAGE_KEY, so they must never change.
    const ZOOM_NONE = 0;

    // Identifies the zoom mode that fills the screen with the video.
    const ZOOM_FILL = 1;

    // Identifies the zoom mode that crops the letterbox bars off the video.
    const ZOOM_LETTERBOX = 2;

    // Identifies the freeform zoom and pan mode. It is omitted from Remember state storage.
    const ZOOM_FREEFORM = 3;

    // Turns a stored value into a zoom mode. Anything that is not a remembered zoom-in mode counts as ZOOM_NONE, so corrupted storage never reaches the extension.
    function toZoomMode(value) {
        return value === ZOOM_FILL || value === ZOOM_LETTERBOX ? value : ZOOM_NONE;
    }

    // Maps the command names declared in manifest.json to the zoom modes that they toggle.
    const COMMAND_ZOOM_MODES = {
        'fill-screen': ZOOM_FILL,
        'remove-letterbox': ZOOM_LETTERBOX,
        'freeform-zoom': ZOOM_FREEFORM,
    };

    // Maps long-press setting values to the zoom modes that they toggle.
    const LONG_PRESS_ZOOM_MODES = {
        fill: ZOOM_FILL,
        letterbox: ZOOM_LETTERBOX,
        freeform: ZOOM_FREEFORM,
    };

    // Lists the events that the browser synthesizes from a touch gesture and that pages read as a right click, a tap, or a click.
    const GHOST_EVENT_TYPES = ['contextmenu', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick'];

    // Stores the icon of the fill button.
    const ICON_FILL = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="icon icon-tabler icons-tabler-outline icon-tabler-arrows-maximize" style="width: 20px; height: 20px; flex-shrink: 0; pointer-events: none;"><path stroke="none" d="M0 0h24v24H0z" fill="none"/><path d="M16 4l4 0l0 4"/><path d="M14 10l6 -6"/><path d="M8 20l-4 0l0 -4"/><path d="M4 20l6 -6"/><path d="M16 20l4 0l0 -4"/><path d="M14 14l6 6"/><path d="M8 4l-4 0l0 4"/><path d="M4 4l6 6"/></svg>`;

    // Stores the icon of the reset button.
    const ICON_RESET = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="icon icon-tabler icons-tabler-outline icon-tabler-arrows-minimize" style="width: 20px; height: 20px; flex-shrink: 0; pointer-events: none;"><path stroke="none" d="M0 0h24v24H0z" fill="none"/><path d="M5 9l4 0l0 -4"/><path d="M3 3l6 6"/><path d="M5 15l4 0l0 4"/><path d="M3 21l6 -6"/><path d="M19 9l-4 0l0 -4"/><path d="M15 9l6 -6"/><path d="M19 15l-4 0l0 4"/><path d="M15 15l6 6"/></svg>`;

    // Stores the icon of the letterbox button.
    const ICON_LETTERBOX = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="icon icon-tabler icons-tabler-outline icon-tabler-crop" style="pointer-events: none;"><path stroke="none" d="M0 0h24v24H0z" fill="none" /><path d="M7 4v12a1 1 0 0 0 1 1h12" /><path d="M4 7h12a1 1 0 0 1 1 1v12" /></svg>`;

    // Stores the icon of the freeform zoom button.
    const ICON_FREEFORM = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="icon icon-tabler icons-tabler-outline icon-tabler-zoom" style="width: 20px; height: 20px; flex-shrink: 0; pointer-events: none;"><path stroke="none" d="M0 0h24v24H0z" fill="none" /><path d="M3 10a7 7 0 1 0 14 0a7 7 0 1 0 -14 0" /><path d="M21 21l-6 -6" /></svg>`;

    // Maps each zoom mode to the label and icon of the on-screen button that selects it. The no-zoom mode is the reset button.
    const BUTTON_DEFINITIONS = {
        [ZOOM_NONE]: { label: 'Reset', icon: ICON_RESET },
        [ZOOM_FILL]: { label: 'Fill Screen', icon: ICON_FILL },
        [ZOOM_LETTERBOX]: { label: 'Remove Letterboxing', icon: ICON_LETTERBOX },
        [ZOOM_FREEFORM]: { label: 'Freeform Zoom', icon: ICON_FREEFORM },
    };

    // Stores the shared no-selection and no-callout rules for all on-screen controls.
    const CONTROL_USER_SELECT_STYLE = `
    user-select: none; -webkit-user-select: none;
    -webkit-touch-callout: none; -webkit-tap-highlight-color: transparent;
    `;

    // Stores the inline style of every on-screen button.
    const BUTTON_STYLE = `
    background: rgba(28,28,28,0.8); color: #fff;
    border: 0px; padding: 8px 14px;
    border-radius: 28px; cursor: pointer; font-size: 14px; font-weight: 500;
    opacity: 0.4; transition: opacity 0.2s, background 0.2s;
    pointer-events: auto; backdrop-filter: blur(4px); font-family: sans-serif;
    display: flex; align-items: center; gap: 6px; white-space: nowrap;
    ${CONTROL_USER_SELECT_STYLE}
    `;

    // Stores the inline style of the container that holds the on-screen buttons.
    const BUTTON_CONTAINER_STYLE = `
    position: fixed; right: 12px; top: 25%; transform: translateY(-25%);
    z-index: 2147483647; display: flex; flex-direction: column; gap: 10px;
    pointer-events: none;
    opacity: 0; visibility: hidden;
    transition: opacity 0.25s ease, visibility 0.25s;
    ${CONTROL_USER_SELECT_STYLE}
    `;

    // Stores the inline styles of the vertical zoom slider shown in Freeform Zoom mode.
    const SLIDER_WRAPPER_STYLE = `
    background: rgba(28,28,28,0.8);
    border-radius: 28px; padding: 14px 0;
    width: 40px; height: 160px;
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    align-self: flex-end; cursor: pointer;
    opacity: 0.4; transition: opacity 0.2s, background 0.2s;
    pointer-events: auto; backdrop-filter: blur(4px);
    touch-action: none;
    ${CONTROL_USER_SELECT_STYLE}
    `;

    const SLIDER_TRACK_STYLE = `
    position: relative; width: 4px; height: 100%;
    background: rgba(255,255,255,0.28); border-radius: 999px;
    pointer-events: none;
    `;

    const SLIDER_FILL_STYLE = `
    position: absolute; left: 0; right: 0; bottom: 0;
    background: #ff5500; border-radius: 999px;
    pointer-events: none;
    `;

    const SLIDER_THUMB_STYLE = `
    position: absolute; left: 50%; width: 16px; height: 16px;
    border-radius: 50%; background: #fff;
    box-shadow: 0 1px 4px rgba(0,0,0,0.5);
    transform: translate(-50%, 50%);
    pointer-events: none;
    `;

    // ---- Environment -----------------------------------------------------

    // Stores the lowercase hostname of the current frame, which is used for site matching.
    const hostname = location.hostname.toLowerCase();

    // ---- State -----------------------------------------------------------

    // Holds the loaded settings, which are the single source of truth for every setting.
    let settings = null;

    // Holds the element that is currently fullscreen. It is null when no fullscreen video is playing, and it is the only element the extension keeps.
    let fullscreenEl = null;

    // Holds the current zoom mode.
    let zoomMode = ZOOM_NONE;

    // Holds the automatic zoom mode that should still be applied as soon as it becomes available, or ZOOM_NONE when nothing is pending.
    let pendingZoomMode = ZOOM_NONE;

    // Holds the remembered zoom mode, which is the last zoom mode that the user chose.
    // It is kept in memory so that entering fullscreen can apply it instantly, and it follows the stored value across frames and tabs.
    let lastZoomMode = ZOOM_NONE;

    // Holds the active Freeform Zoom scale and normalized pan coordinates (fractions of unscaled video width/height).
    let freeformScale = FREEFORM_DEFAULT_ZOOM;
    let appliedFreeformScale = 1;
    let freeformNormX = 0;
    let freeformNormY = 0;

    // Holds the timer that restores the temporary zoom styles once the zoom-out animation ends.
    let zoomCleanupTimer = null;

    // Maps each running feature, identified by its start function, to the controller that stops it.
    const runningFeatures = new Map();

    // Maps each modified element to the original inline value and priority of every style property that was changed on it.
    const originalStyles = new Map();

    // Holds the distance between the two fingers when the current pinch started.
    let pinchStartDistance = null;

    // Tells whether the current pinch or two-finger hold has already triggered its zoom.
    let gestureDone = false;

    // Holds the timer that recognizes a two-finger press-and-hold gesture.
    let twoFingerHoldTimer = null;

    // Maps each tracked touch identifier to its starting { x, y } coordinates during a two-finger hold.
    let twoFingerHoldStarts = null;

    // Holds the previous two-finger pinch distance and midpoint during Freeform Zoom touch navigation.
    let freeformPinchPrev = null;

    // Holds the identifiers of the touch pointers that are currently down.
    const touchPointers = new Set();

    // Tells whether a multi-finger touch gesture is in progress, so that the page must not see the rest of its touch events.
    let hidingTouches = false;

    // Tells whether a multi-finger pointer gesture is in progress, so that the page must not see the rest of its pointer events.
    let hidingPointers = false;

    // Holds the first touch that the page saw start, as its target and Touch object, so that it can be cancelled if a second finger lands.
    let firstTouch = null;

    // Holds the first touch pointer that the page saw start, as its target, pointer identifier and starting coordinates, so that it can be abandoned if a second finger lands.
    let firstPointer = null;

    // Holds the time, as a performance.now() value, until which ghost events from a multi-finger gesture are swallowed.
    // It is pushed forward by every multi-finger event, so it expires on its own even if the end of a gesture is never reported.
    let ghostGuardUntil = 0;

    // Holds the timer that recognizes a long press on a fullscreen button.
    let longPressTimer = null;

    // Holds the pointer identifier and starting coordinates of a pending long press, or null when none is active.
    let longPressState = null;

    // Tells whether a long press just triggered, so that the ensuing release and click events are suppressed.
    let suppressLongPressRelease = false;

    // Holds the fallback timer that clears suppressLongPressRelease if no click follows a long press.
    let suppressReleaseTimer = null;

    // Holds the container of the on-screen buttons, or null while the buttons are hidden by the settings.
    let buttonContainer = null;

    // Holds references to the Freeform Zoom vertical slider elements and drag state.
    let sliderFillEl = null;
    let sliderThumbEl = null;
    let sliderDragging = false;

    // Holds the timer that hides the on-screen buttons after a period without interaction.
    let hideTimer = null;

    // Holds the time of the last interaction that revealed the on-screen buttons.
    let lastActivityTime = 0;

    // Tracks on-screen control visibility and touch tap state so the first tap when hidden only reveals controls.
    let buttonsVisible = false;
    let unhideTapPending = false;
    let lastInputWasTouch = false;
    const activeUiTouchPointers = new Set();
    let activeUiDomTouches = 0;

    // ---- Feature lifecycle -----------------------------------------------

    // Brings a feature in line with its desired state. A feature is identified by its start function, which receives an abort signal.
    // Stopping a feature aborts its signal, which removes its listeners and runs its cleanup.
    function syncFeature(start, shouldRun) {
        const running = runningFeatures.get(start);
        if (Boolean(running) === Boolean(shouldRun)) return;
        if (running) {
            runningFeatures.delete(start);
            running.abort();
            return;
        }
        const controller = new AbortController();
        runningFeatures.set(start, controller);
        start(controller.signal);
    }

    // Registers a cleanup function that runs once when the abort signal fires.
    function onStop(signal, cleanup) {
        signal.addEventListener('abort', cleanup, { once: true });
    }

    // Adds a capturing listener that is removed automatically when the abort signal fires.
    function listenCapture(target, type, handler, signal, passive = true) {
        target.addEventListener(type, handler, { capture: true, passive, signal });
    }

    // Brings every fullscreen feature in line with the settings and with whether a fullscreen video is playing.
    function syncFeatures() {
        const inFullscreen = Boolean(fullscreenEl);
        syncFeature(startSession, inFullscreen);
        syncFeature(startGhostGuard, inFullscreen);
        syncFeature(startGestures, inFullscreen && settings.pinchGestures);
        syncFeature(startLongPress, inFullscreen && settings.longPressAction !== 'off');
        syncFeature(startFreeformPan, inFullscreen && zoomMode === ZOOM_FREEFORM);
        syncFeature(startButtons, inFullscreen && (!settings.hideButtons || zoomMode === ZOOM_FREEFORM));
    }

    // ---- Site matching ---------------------------------------------------

    // Tells whether the current hostname equals a list entry or is a subdomain of it.
    function hostMatches(entry) {
        if (typeof entry !== 'string') return false;
        const domain = entry.trim().toLowerCase();
        if (!domain) return false;
        return hostname === domain || hostname.endsWith('.' + domain);
    }

    // Tells whether the extension is enabled on the current site according to the allow or deny list.
    function isSiteEnabled() {
        const isAllowMode = settings.mode === 'allow';
        const matched = (isAllowMode ? settings.allowList : settings.denyList).some(hostMatches);
        return isAllowMode ? matched : !matched;
    }

    // Tells whether background play is enabled on the current site.
    // In everywhere mode it follows the site allow/deny list, while in custom mode it uses its own domain list.
    function isBackgroundPlayEnabled(siteEnabled) {
        if (settings.backgroundPlay === 'everywhere') return siteEnabled;
        if (settings.backgroundPlay === 'custom') return settings.backgroundPlayList.some(hostMatches);
        return false;
    }

    // ---- Page helpers ----------------------------------------------------

    // Clamps a number between min and max.
    function clampValue(value, min, max) {
        return Math.min(max, Math.max(min, value));
    }

    // Finds the video inside a root element. When several videos exist, it returns the one with the largest area.
    function findVideo(root) {
        if (root.tagName === 'VIDEO') return root;
        const videos = root.querySelectorAll('video');
        if (videos.length < 2) return videos[0] || null;
        let best = videos[0];
        let bestArea = 0;
        for (const video of videos) {
            const rect = video.getBoundingClientRect();
            if (rect.width * rect.height > bestArea) {
                best = video;
                bestArea = rect.width * rect.height;
            }
        }
        return best;
    }

    // Returns the element that is scaled when zooming, preferring a known video wrapper container when present.
    function getZoomTarget(video) {
        return video.closest(ZOOM_CONTAINER_SELECTOR) || video;
    }

    // Returns the distance in pixels between two touch points.
    function touchDistance(a, b) {
        return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    }

    // ---- Style bookkeeping -----------------------------------------------

    // Sets an inline style property and remembers its original value the first time that it is changed.
    function setStyle(el, property, value, important = false) {
        let saved = originalStyles.get(el);
        if (!saved) {
            saved = new Map();
            originalStyles.set(el, saved);
        }
        if (!saved.has(property)) {
            saved.set(property, {
                value: el.style.getPropertyValue(property),
                priority: el.style.getPropertyPriority(property),
            });
        }
        el.style.setProperty(property, value, important ? 'important' : '');
    }

    // Puts one inline style property of one element back to its original value.
    function restoreStyle(el, property) {
        const saved = originalStyles.get(el);
        const original = saved && saved.get(property);
        if (!original) return;
        if (original.value) {
            el.style.setProperty(property, original.value, original.priority);
        } else {
            el.style.removeProperty(property);
        }
        saved.delete(property);
    }

    // Puts one inline style property back to its original value on every element that it was changed on.
    function restoreProperty(property) {
        for (const el of originalStyles.keys()) restoreStyle(el, property);
    }

    // Puts every modified inline style back to its original value and forgets all modified elements.
    function restoreAllStyles() {
        for (const [el, saved] of originalStyles) {
            for (const property of [...saved.keys()]) restoreStyle(el, property);
        }
        originalStyles.clear();
    }

    // ---- Zoom calculation ------------------------------------------------

    // Returns the video ratio and the screen ratio, or null while either size is still unknown.
    function getRatios(video) {
        const { videoWidth, videoHeight } = video;
        const { innerWidth, innerHeight } = window;
        if (!videoWidth || !videoHeight || !innerWidth || !innerHeight) return null;
        return { videoRatio: videoWidth / videoHeight, screenRatio: innerWidth / innerHeight };
    }

    // Tells whether a video aspect ratio counts as 16:9.
    function is16By9(videoRatio) {
        return Math.abs(videoRatio - RATIO_16_9) < ASPECT_TOLERANCE;
    }

    // Returns the allowed cropped aspect ratio bounds [minVertical, maxHorizontal] for a video.
    // Infinity for maxHorizontal and 0 for minVertical mean unrestricted; videoRatio for minVertical disallows vertical cropping.
    function getCropLimits(videoRatio) {
        let maxHorizontal = Infinity;
        let minVertical = 0;

        if (settings.limitCropAll) {
            if (videoRatio <= RATIO_3_2) {
                maxHorizontal = RATIO_16_9;
                minVertical = videoRatio;
            } else if (videoRatio >= RATIO_2_1) {
                maxHorizontal = RATIO_5_2;
                minVertical = RATIO_16_9;
            } else {
                maxHorizontal = RATIO_5_2;
                minVertical = RATIO_3_2;
            }
        }

        if (settings.hideCameraCutout && videoRatio < RATIO_2_1) {
            maxHorizontal = Math.min(maxHorizontal, RATIO_2_1);
        }

        if (settings.allowVerticalCrop && videoRatio > 1) {
            minVertical = Math.min(minVertical, 1 / videoRatio);
        }

        return { maxHorizontal, minVertical };
    }

    // Returns the fill-screen scale, clamped so the visible aspect ratio stays within the configured bounds.
    function getFillScale(videoRatio, screenRatio) {
        const { maxHorizontal, minVertical } = getCropLimits(videoRatio);
        if (screenRatio > videoRatio) {
            const targetRatio = Math.max(videoRatio, Math.min(screenRatio, maxHorizontal));
            return targetRatio / videoRatio;
        }
        if (screenRatio < videoRatio) {
            const targetRatio = Math.min(videoRatio, Math.max(screenRatio, minVertical));
            return videoRatio / targetRatio;
        }
        return 1;
    }

    // Returns the scale that a zoom mode would apply to the video, or one when the mode does not apply to this video.
    // Removing the letterbox applies only to 16:9 videos and is not subject to the fill-screen crop limits.
    function getZoomScale(mode, video) {
        const ratios = getRatios(video);
        if (!ratios) return 1;
        const { videoRatio, screenRatio } = ratios;
        if (mode === ZOOM_FILL) {
            return getFillScale(videoRatio, screenRatio);
        }
        if (mode === ZOOM_LETTERBOX && is16By9(videoRatio)) {
            return LETTERBOX_SCALE;
        }
        if (mode === ZOOM_FREEFORM) {
            return freeformScale;
        }
        return 1;
    }

    // Returns the transform origin that keeps the center of the video fixed while the target scales, or null when the video has no size.
    function getZoomOrigin(video, target) {
        const videoRect = video.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        if (!videoRect.width || !videoRect.height) return null;
        const x = videoRect.left + videoRect.width / 2 - targetRect.left;
        const y = videoRect.top + videoRect.height / 2 - targetRect.top;
        return `${x}px ${y}px`;
    }

    // Returns the unscaled video dimensions and maximum pan offsets in pixels for a given scale.
    function getFreeformGeometry(video, scale) {
        const rect = video.getBoundingClientRect();
        if (!rect.width || !rect.height) return null;
        const currentScale = zoomMode === ZOOM_FREEFORM ? appliedFreeformScale : 1;
        const unscaledWidth = rect.width / currentScale;
        const unscaledHeight = rect.height / currentScale;
        const maxPanX = Math.max(0, (unscaledWidth * scale - window.innerWidth) / 2);
        const maxPanY = Math.max(0, (unscaledHeight * scale - window.innerHeight) / 2);
        return { unscaledWidth, unscaledHeight, maxPanX, maxPanY };
    }

    // Resets in-memory Freeform Zoom parameters back to defaults.
    function resetFreeformStateValues() {
        freeformScale = FREEFORM_DEFAULT_ZOOM;
        appliedFreeformScale = 1;
        freeformNormX = 0;
        freeformNormY = 0;
    }

    // ---- Zoom application ------------------------------------------------

    // Puts the temporary transition and transform origin of the zoom target back to their original values.
    function restoreZoomStyles(target) {
        restoreStyle(target, 'transition');
        restoreStyle(target, 'transform-origin');
    }

    // Removes the zoom from the target, either with the zoom animation or instantly.
    function clearZoom(target, animate) {
        setStyle(target, 'transition', animate ? ZOOM_TRANSITION : 'none');
        void target.offsetWidth;
        restoreStyle(target, 'transform');
        if (animate) {
            // Waits for the animation to end before the temporary styles are restored.
            zoomCleanupTimer = setTimeout(() => {
                zoomCleanupTimer = null;
                restoreZoomStyles(target);
            }, ZOOM_DURATION_MS + ZOOM_CLEANUP_MARGIN_MS);
        } else {
            void target.offsetWidth;
            restoreZoomStyles(target);
        }
    }

    // Updates the Freeform Zoom scale and normalized pan coordinates directly without animation.
    function applyFreeformTransform(nextScale, nextPxX, nextPxY) {
        const video = fullscreenEl && findVideo(fullscreenEl);
        if (!video) return;
        const target = getZoomTarget(video);
        const clampedScale = clampValue(nextScale, FREEFORM_MIN_ZOOM, FREEFORM_MAX_ZOOM);
        const geom = getFreeformGeometry(video, clampedScale);
        if (!geom) return;

        const { unscaledWidth, unscaledHeight, maxPanX, maxPanY } = geom;
        const clampedX = clampValue(nextPxX, -maxPanX, maxPanX);
        const clampedY = clampValue(nextPxY, -maxPanY, maxPanY);

        clearTimeout(zoomCleanupTimer);
        zoomCleanupTimer = null;
        setStyle(target, 'transition', 'none');
        setStyle(target, 'transform', `translate(${clampedX}px, ${clampedY}px) scale(${clampedScale})`);

        freeformScale = clampedScale;
        appliedFreeformScale = clampedScale;
        freeformNormX = unscaledWidth ? clampedX / unscaledWidth : 0;
        freeformNormY = unscaledHeight ? clampedY / unscaledHeight : 0;

        updateFreeformSlider();
    }

    // Applies a zoom mode to the fullscreen video. A mode that does not reach the zoom threshold leaves the video unzoomed (except Freeform Zoom which allows 1X).
    function applyZoom(mode, animate) {
        const video = fullscreenEl && findVideo(fullscreenEl);
        if (!video) return;
        const target = getZoomTarget(video);
        const scale = getZoomScale(mode, video);
        const wasZoomed = zoomMode !== ZOOM_NONE;
        const shouldZoom = mode === ZOOM_FREEFORM || scale > ZOOM_THRESHOLD;
        clearTimeout(zoomCleanupTimer);
        zoomCleanupTimer = null;

        // Captures the active visual transform before resetting to natural size so animations start from the current zoom state.
        let origin = null;
        let previousTransform = null;
        if (shouldZoom) {
            previousTransform = getComputedStyle(target).transform;
            setStyle(target, 'transition', 'none');
            setStyle(target, 'transform', 'none');
            appliedFreeformScale = 1;
            origin = getZoomOrigin(video, target);
        }

        if (origin) {
            setStyle(target, 'transform-origin', origin, true);
            let nextTransform;
            if (mode === ZOOM_FREEFORM) {
                cancelTwoFingerHold();
                const geom = getFreeformGeometry(video, scale);
                const pxX = geom ? clampValue(freeformNormX * geom.unscaledWidth, -geom.maxPanX, geom.maxPanX) : 0;
                const pxY = geom ? clampValue(freeformNormY * geom.unscaledHeight, -geom.maxPanY, geom.maxPanY) : 0;
                if (geom) {
                    freeformNormX = geom.unscaledWidth ? pxX / geom.unscaledWidth : 0;
                    freeformNormY = geom.unscaledHeight ? pxY / geom.unscaledHeight : 0;
                }
                nextTransform = `translate(${pxX}px, ${pxY}px) scale(${scale})`;
                appliedFreeformScale = scale;
            } else {
                appliedFreeformScale = 1;
                nextTransform = `scale(${scale})`;
            }

            if (animate) {
                if (previousTransform && previousTransform !== 'none') {
                    setStyle(target, 'transform', previousTransform);
                }
                void target.offsetWidth;
                setStyle(target, 'transition', ZOOM_TRANSITION);
            }
            setStyle(target, 'transform', nextTransform);
            zoomMode = mode;
        } else {
            // Leaves the video unzoomed and undoes any change that was made while measuring.
            if (previousTransform && previousTransform !== 'none') {
                setStyle(target, 'transform', previousTransform);
            }
            appliedFreeformScale = 1;
            zoomMode = ZOOM_NONE;
            if (wasZoomed || shouldZoom) clearZoom(target, animate && wasZoomed);
        }
        syncFeatures();
        updateButtons();
    }

    // Stores the zoom mode that the user chose, so that the next fullscreen session can pick up where this one left off.
    // Nothing is stored outside Remember mode, and Freeform Zoom is always omitted.
    function saveZoomMode(mode) {
        if (settings.fillMode !== 'remember' || mode === ZOOM_FREEFORM) return;
        lastZoomMode = mode;
        chrome.storage.local.set({ [LAST_ZOOM_STORAGE_KEY]: mode });
    }

    // Applies a zoom mode that the user requested. The animation follows the zoom animation setting.
    // The zoom mode is remembered only when the request changed it, so that a request that cannot zoom the video does not erase the remembered mode.
    // Freeform Zoom is completely omitted from Remember state so entering or resetting it never writes to storage.
    function setZoom(mode) {
        pendingZoomMode = ZOOM_NONE;
        const previousMode = zoomMode;
        if (mode === ZOOM_FREEFORM && previousMode !== ZOOM_FREEFORM) {
            resetFreeformStateValues();
        } else if (mode === ZOOM_NONE && previousMode === ZOOM_FREEFORM) {
            resetFreeformStateValues();
        }
        applyZoom(mode, settings.zoomAnimation);
        if (zoomMode !== previousMode && zoomMode !== ZOOM_FREEFORM && previousMode !== ZOOM_FREEFORM) {
            saveZoomMode(zoomMode);
        }
    }

    // Switches a zoom mode on when no zoom is active, and switches it off when it is the active mode.
    function toggleZoom(mode) {
        if (zoomMode === mode) {
            setZoom(ZOOM_NONE);
        } else if (zoomMode === ZOOM_NONE) {
            setZoom(mode);
        }
    }

    // Returns the zoom mode that should be applied automatically upon entering fullscreen, or ZOOM_NONE in manual mode.
    function getInitialPendingZoom() {
        if (settings.fillMode === 'remember') return lastZoomMode;
        if (settings.fillMode === 'auto') return ZOOM_FILL;
        return ZOOM_NONE;
    }

    // Tells whether a pending automatic zoom mode can be applied to the video right now.
    // Auto fill only triggers when the available fill-screen scale is at or below AUTO_FILL_MAX_SCALE.
    function canApplyPendingZoom(mode, video) {
        const scale = getZoomScale(mode, video);
        if (scale <= ZOOM_THRESHOLD) return false;
        if (settings.fillMode === 'auto') return scale <= AUTO_FILL_MAX_SCALE + AUTO_FILL_EPSILON;
        return true;
    }

    // Brings the zoom in line with the current layout without animation. It also applies any pending automatic zoom as soon as it becomes available for the video.
    // Until then the video simply stays zoomed out, and the stored mode is left untouched.
    function refreshZoom() {
        if (!fullscreenEl) return;
        if (pendingZoomMode !== ZOOM_NONE && zoomMode === ZOOM_NONE) {
            const video = findVideo(fullscreenEl);
            if (video && canApplyPendingZoom(pendingZoomMode, video)) {
                const mode = pendingZoomMode;
                pendingZoomMode = ZOOM_NONE;
                applyZoom(mode, false);
                return;
            }
        }
        if (zoomMode !== ZOOM_NONE) {
            applyZoom(zoomMode, false);
        } else {
            updateButtons();
        }
    }

    // ---- Feature: fullscreen session -------------------------------------

    // Prepares the fullscreen element and the video for zooming, and keeps the zoom in line with size changes. Stopping it restores every modified style.
    function startSession(signal) {
        const video = findVideo(fullscreenEl);
        const target = getZoomTarget(video);
        setStyle(fullscreenEl, 'overflow', 'hidden');
        setStyle(target, 'will-change', 'transform');

        // Refreshes the zoom whenever the window or the video changes size.
        listenCapture(window, 'resize', refreshZoom, signal);
        listenCapture(fullscreenEl, 'loadedmetadata', refreshZoom, signal);
        listenCapture(fullscreenEl, 'resize', refreshZoom, signal);

        // Refreshes the zoom whenever the layout box of the video or the zoom target changes size.
        const resizeObserver = new ResizeObserver(() => refreshZoom());
        resizeObserver.observe(video);
        if (target !== video) resizeObserver.observe(target);

        onStop(signal, () => {
            resizeObserver.disconnect();
            clearTimeout(zoomCleanupTimer);
            zoomCleanupTimer = null;
            restoreAllStyles();
        });
    }

    // ---- Feature: viewport-fit=cover -------------------------------------

    // Returns viewport meta content with any existing viewport-fit directive replaced by viewport-fit=cover.
    function withViewportFitCover(content) {
        const directives = (content || '')
            .split(',')
            .map((directive) => directive.trim())
            .filter((directive) => directive && !/^viewport-fit\s*=/i.test(directive));
        directives.push('viewport-fit=cover');
        return directives.join(', ');
    }

    // Forces viewport-fit=cover for as long as the extension is enabled on the page. Stopping it restores or removes the viewport meta tag.
    function startViewport(signal) {
        let meta = document.querySelector('meta[name="viewport"]');
        const created = !meta;
        const originalContent = meta ? meta.getAttribute('content') : null;
        if (created) {
            meta = document.createElement('meta');
            meta.name = 'viewport';
            meta.content = 'width=device-width, initial-scale=1.0, viewport-fit=cover';
            (document.head || document.documentElement).appendChild(meta);
        } else {
            meta.setAttribute('content', withViewportFitCover(originalContent));
        }

        onStop(signal, () => {
            if (created) {
                meta.remove();
            } else if (originalContent === null) {
                meta.removeAttribute('content');
            } else {
                meta.setAttribute('content', originalContent);
            }
        });
    }

    // ---- Feature: pinch gestures -----------------------------------------

    // Cancels the default behavior of a touch event and hides it from the page.
    function blockTouchEvent(event) {
        if (event.cancelable) event.preventDefault();
        event.stopImmediatePropagation();
    }

    // Makes the page abandon a touch pointer that it saw start and will never see end.
    // Cancels at the original position first so players that honor pointercancel abort immediately with zero movement.
    // A move follows so players that ignore pointercancel still clear any pending long-press timer.
    function abandonPagePointer(target, pointerId, x, y) {
        if (!target || !target.isConnected) return;
        const abandonedX = x + PAGE_TOUCH_ABANDON_DISTANCE <= window.innerWidth
        ? x + PAGE_TOUCH_ABANDON_DISTANCE
        : x - PAGE_TOUCH_ABANDON_DISTANCE;
        const init = { pointerId, pointerType: 'touch', isPrimary: true, bubbles: true, composed: true };
        target.dispatchEvent(new PointerEvent('pointercancel', { ...init, clientX: x, clientY: y }));
        target.dispatchEvent(new PointerEvent('pointermove', { ...init, clientX: abandonedX, clientY: y }));
    }

    // Makes the page abandon a touch that it saw start and will never see end, in the same way as abandonPagePointer does for pointer events.
    // Dispatches touchcancel at the original coordinates first so players that honor touchcancel abort before seeing any movement, rather than reading a swipe.
    // Follows with touchmove and touchend so players that ignore touchcancel clear their long-press timer and active touch state without reading a tap.
    function abandonPageTouch(target, touch) {
        if (!target || !target.isConnected || !touch) return;
        const { identifier, clientX: x, clientY: y } = touch;
        const abandonedX = x + PAGE_TOUCH_ABANDON_DISTANCE <= window.innerWidth
        ? x + PAGE_TOUCH_ABANDON_DISTANCE
        : x - PAGE_TOUCH_ABANDON_DISTANCE;
        try {
            const moved = new Touch({ identifier, target, clientX: abandonedX, clientY: y });
            const init = { bubbles: true, cancelable: true, composed: true, view: window };
            target.dispatchEvent(new TouchEvent('touchcancel', { ...init, touches: [], targetTouches: [], changedTouches: [touch] }));
            target.dispatchEvent(new TouchEvent('touchmove', { ...init, touches: [moved], targetTouches: [moved], changedTouches: [moved] }));
            target.dispatchEvent(new TouchEvent('touchend', { ...init, touches: [], targetTouches: [], changedTouches: [moved] }));
        } catch (error) {
            // Leaves the page alone on browsers that cannot construct touch events.
        }
    }

    // Abandons the first finger that the page saw touch down, once a second finger lands.
    // The page never sees the rest of the gesture, so without this it would keep waiting for that finger, and a press-and-hold gesture would never end.
    function cancelPageTouch() {
        const pointer = firstPointer;
        const touch = firstTouch;
        firstPointer = null;
        firstTouch = null;
        if (pointer) abandonPagePointer(pointer.target, pointer.pointerId, pointer.x, pointer.y);
        if (touch) abandonPageTouch(touch.target, touch.touch);
    }

    // Cancels a pending two-finger hold gesture.
    function cancelTwoFingerHold() {
        clearTimeout(twoFingerHoldTimer);
        twoFingerHoldTimer = null;
        twoFingerHoldStarts = null;
    }

    // Starts the two-finger hold timer when two fingers touch down outside Freeform Zoom mode.
    function startTwoFingerHold(touches) {
        cancelTwoFingerHold();
        if (zoomMode === ZOOM_FREEFORM || touches.length !== 2) return;
        twoFingerHoldStarts = new Map();
        for (const touch of touches) {
            twoFingerHoldStarts.set(touch.identifier, { x: touch.clientX, y: touch.clientY });
        }
        twoFingerHoldTimer = setTimeout(() => {
            twoFingerHoldTimer = null;
            twoFingerHoldStarts = null;
            if (!fullscreenEl || zoomMode === ZOOM_FREEFORM) return;
            if (zoomMode === ZOOM_LETTERBOX) {
                gestureDone = true;
                if (navigator.vibrate) navigator.vibrate(TWO_FINGER_HOLD_VIBRATION_MS);
                setZoom(ZOOM_NONE);
            } else if (zoomMode === ZOOM_NONE || zoomMode === ZOOM_FILL) {
                const video = findVideo(fullscreenEl);
                if (!video || getZoomScale(ZOOM_LETTERBOX, video) <= ZOOM_THRESHOLD) return;
                gestureDone = true;
                if (navigator.vibrate) navigator.vibrate(TWO_FINGER_HOLD_VIBRATION_MS);
                setZoom(ZOOM_LETTERBOX);
            }
        }, TWO_FINGER_HOLD_MS);
    }

    // Tells whether either finger has moved beyond the drift tolerance since the two-finger hold began.
    function hasTwoFingerHoldDrifted(touches) {
        if (!twoFingerHoldStarts || touches.length !== 2) return true;
        for (const touch of touches) {
            const start = twoFingerHoldStarts.get(touch.identifier);
            if (!start) return true;
            if (Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > TWO_FINGER_HOLD_MOVE_TOLERANCE) {
                return true;
            }
        }
        return false;
    }

    // Tracks touch starts for both pinch zooming and multi-finger gesture blocking.
    // Remembers the first finger so cancelPageTouch can cancel it if a second finger lands, and hides all multi-finger events from the page.
    function onTouchStart(event) {
        if (!event.isTrusted) return;

        if (event.touches.length === 1) {
            hidingTouches = false;
            firstTouch = { target: event.target, touch: event.changedTouches[0] };
            pinchStartDistance = null;
            freeformPinchPrev = null;
            cancelTwoFingerHold();
            return;
        }

        if (event.touches.length >= 2) {
            hidingTouches = true;
            armGhostGuard();
            blockTouchEvent(event);
            cancelPageTouch();
            cancelLongPress();
        }

        if (event.touches.length === 2) {
            pinchStartDistance = touchDistance(event.touches[0], event.touches[1]);
            gestureDone = false;
            freeformPinchPrev = {
                dist: pinchStartDistance,
                midX: (event.touches[0].clientX + event.touches[1].clientX) / 2,
                midY: (event.touches[0].clientY + event.touches[1].clientY) / 2,
            };
            startTwoFingerHold(event.touches);
        } else {
            pinchStartDistance = null;
            freeformPinchPrev = null;
            cancelTwoFingerHold();
        }
    }

    // Zooms in when the fingers spread apart and zooms out when they pinch together, or zooms/pans continuously in Freeform Zoom mode.
    // Keeps hiding leftover single-finger movement after a pinch until every finger lifts, so it is not read as a swipe.
    function onTouchMove(event) {
        if (!event.isTrusted) return;
        if (event.touches.length >= 2) hidingTouches = true;
        if (!hidingTouches) return;

        armGhostGuard();
        blockTouchEvent(event);
        if (event.touches.length !== 2) return;

        if (zoomMode === ZOOM_FREEFORM) {
            const dist = touchDistance(event.touches[0], event.touches[1]);
            const midX = (event.touches[0].clientX + event.touches[1].clientX) / 2;
            const midY = (event.touches[0].clientY + event.touches[1].clientY) / 2;
            if (freeformPinchPrev && freeformPinchPrev.dist > 0 && dist > 0) {
                const video = fullscreenEl && findVideo(fullscreenEl);
                const geom = video && getFreeformGeometry(video, freeformScale);
                if (geom) {
                    const nextScale = clampValue(
                        freeformScale * (dist / freeformPinchPrev.dist),
                        FREEFORM_MIN_ZOOM,
                        FREEFORM_MAX_ZOOM
                    );
                    const ratio = nextScale / freeformScale;
                    const cx = window.innerWidth / 2;
                    const cy = window.innerHeight / 2;
                    const m0x = freeformPinchPrev.midX - cx;
                    const m0y = freeformPinchPrev.midY - cy;
                    const m1x = midX - cx;
                    const m1y = midY - cy;
                    const curPxX = freeformNormX * geom.unscaledWidth;
                    const curPxY = freeformNormY * geom.unscaledHeight;
                    const nextPxX = m1x - ratio * (m0x - curPxX);
                    const nextPxY = m1y - ratio * (m0y - curPxY);
                    applyFreeformTransform(nextScale, nextPxX, nextPxY);
                }
            }
            freeformPinchPrev = { dist, midX, midY };
            return;
        }

        if (twoFingerHoldTimer && hasTwoFingerHoldDrifted(event.touches)) {
            cancelTwoFingerHold();
        }

        if (pinchStartDistance === null || gestureDone) return;
        const delta = touchDistance(event.touches[0], event.touches[1]) - pinchStartDistance;
        if (zoomMode === ZOOM_NONE && delta > PINCH_THRESHOLD) {
            cancelTwoFingerHold();
            setZoom(ZOOM_FILL);
            gestureDone = true;
        } else if (zoomMode !== ZOOM_NONE && delta < -PINCH_THRESHOLD) {
            cancelTwoFingerHold();
            setZoom(ZOOM_NONE);
            gestureDone = true;
        }
    }

    // Ends the current pinch when fewer than two fingers remain, and keeps hiding touch endings from the page until the last finger lifts.
    function onTouchEnd(event) {
        if (!event.isTrusted) return;
        if (event.touches.length < 2) {
            pinchStartDistance = null;
            gestureDone = false;
            freeformPinchPrev = null;
            cancelTwoFingerHold();
        }

        // An ending event no longer lists the lifted fingers in touches, so those are added back.
        const fingers = event.touches.length + event.changedTouches.length;
        if (fingers >= 2) hidingTouches = true;

        const hiding = hidingTouches;
        if (event.touches.length === 0) {
            hidingTouches = false;
            firstTouch = null;
        }
        if (hiding) {
            armGhostGuard();
            event.stopImmediatePropagation();
        }
    }

    // Tracks a touch pointer, remembers the first pointer for cancellation, and hides multi-touch pointer events from the page.
    function onPointerDown(event) {
        if (!event.isTrusted || event.pointerType !== 'touch') return;
        touchPointers.add(event.pointerId);

        if (touchPointers.size === 1) {
            hidingPointers = false;
            firstPointer = { target: event.target, pointerId: event.pointerId, x: event.clientX, y: event.clientY };
            return;
        }

        hidingPointers = true;
        armGhostGuard();
        event.stopImmediatePropagation();
        cancelPageTouch();
        cancelLongPress();
    }

    // Hides touch pointer movement from the page for the remainder of any multi-finger gesture.
    function onPointerMove(event) {
        if (!event.isTrusted || event.pointerType !== 'touch') return;
        if (touchPointers.size >= 2) hidingPointers = true;
        if (hidingPointers) {
            armGhostGuard();
            event.stopImmediatePropagation();
        }
    }

    // Stops tracking a touch pointer that was lifted or cancelled, and keeps hiding pointer endings until the last finger lifts.
    function onPointerEnd(event) {
        if (!event.isTrusted || event.pointerType !== 'touch') return;
        const hadPointer = touchPointers.delete(event.pointerId);
        const fingers = touchPointers.size + (hadPointer ? 1 : 0);
        if (fingers >= 2) hidingPointers = true;

        const hiding = hidingPointers;
        if (touchPointers.size === 0) {
            hidingPointers = false;
            firstPointer = null;
        }
        if (hiding) {
            armGhostGuard();
            event.stopImmediatePropagation();
        }
    }

    // Listens for pinch and two-finger hold gestures on the fullscreen element, blocks competing page multi-touch gestures, and disables the browser's own touch handling there.
    function startGestures(signal) {
        const video = findVideo(fullscreenEl);
        if (video) setStyle(video, 'touch-action', 'none', true);
        setStyle(fullscreenEl, 'touch-action', 'none', true);

        listenCapture(fullscreenEl, 'touchstart', onTouchStart, signal, false);
        listenCapture(fullscreenEl, 'touchmove', onTouchMove, signal, false);
        listenCapture(fullscreenEl, 'touchend', onTouchEnd, signal);
        listenCapture(fullscreenEl, 'touchcancel', onTouchEnd, signal);
        listenCapture(fullscreenEl, 'pointerdown', onPointerDown, signal);
        listenCapture(fullscreenEl, 'pointermove', onPointerMove, signal);
        listenCapture(fullscreenEl, 'pointerup', onPointerEnd, signal);
        listenCapture(fullscreenEl, 'pointercancel', onPointerEnd, signal);

        onStop(signal, () => {
            restoreProperty('touch-action');
            cancelTwoFingerHold();
            touchPointers.clear();
            pinchStartDistance = null;
            gestureDone = false;
            freeformPinchPrev = null;
            hidingTouches = false;
            hidingPointers = false;
            firstTouch = null;
            firstPointer = null;
        });
    }

    // ---- Feature: Freeform mouse drag panning ----------------------------

    // Enables left-click + drag panning across the fullscreen player while in Freeform Zoom mode.
    function startFreeformPan(signal) {
        let dragPointerId = null;
        let dragStartX = 0;
        let dragStartY = 0;
        let dragStartPxX = 0;
        let dragStartPxY = 0;
        let isDragging = false;
        let suppressDragClick = false;
        let suppressDragClickTimer = null;

        function clearSuppressDragClick() {
            clearTimeout(suppressDragClickTimer);
            suppressDragClickTimer = null;
            suppressDragClick = false;
        }

        function finishDrag() {
            dragPointerId = null;
            if (isDragging) {
                isDragging = false;
                if (fullscreenEl) restoreStyle(fullscreenEl, 'cursor');
            }
        }

        function onPanPointerDown(event) {
            if (!event.isTrusted || event.button !== 0 || event.pointerType === 'touch') return;
            if (dragPointerId !== null) return;
            if (buttonContainer && event.target instanceof Node && buttonContainer.contains(event.target)) return;
            if (findFullscreenButton(event)) return;

            const video = fullscreenEl && findVideo(fullscreenEl);
            const geom = video && getFreeformGeometry(video, freeformScale);
            if (!geom) return;

            clearSuppressDragClick();
            dragPointerId = event.pointerId;
            dragStartX = event.clientX;
            dragStartY = event.clientY;
            dragStartPxX = freeformNormX * geom.unscaledWidth;
            dragStartPxY = freeformNormY * geom.unscaledHeight;
            isDragging = false;
        }

        function onPanPointerMove(event) {
            if (!event.isTrusted || event.pointerId !== dragPointerId) return;
            if ((event.buttons & 1) === 0) {
                finishDrag();
                return;
            }
            const deltaX = event.clientX - dragStartX;
            const deltaY = event.clientY - dragStartY;
            if (!isDragging) {
                if (Math.hypot(deltaX, deltaY) < FREEFORM_DRAG_THRESHOLD) return;
                isDragging = true;
                setStyle(fullscreenEl, 'cursor', 'grabbing', true);
            }
            if (event.cancelable) event.preventDefault();
            event.stopPropagation();
            applyFreeformTransform(freeformScale, dragStartPxX + deltaX, dragStartPxY + deltaY);
        }

        function onPanPointerUp(event) {
            if (!event.isTrusted || event.pointerId !== dragPointerId) return;
            const wasDragging = isDragging;
            finishDrag();
            if (!wasDragging) return;

            if (event.cancelable) event.preventDefault();
            event.stopPropagation();
            suppressDragClick = true;
            clearTimeout(suppressDragClickTimer);
            suppressDragClickTimer = setTimeout(clearSuppressDragClick, 200);
        }

        function onPanClick(event) {
            if (!suppressDragClick) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            clearSuppressDragClick();
        }

        listenCapture(fullscreenEl, 'pointerdown', onPanPointerDown, signal);
        listenCapture(window, 'pointermove', onPanPointerMove, signal, false);
        listenCapture(window, 'pointerup', onPanPointerUp, signal, false);
        listenCapture(window, 'pointercancel', onPanPointerUp, signal);
        listenCapture(fullscreenEl, 'click', onPanClick, signal, false);

        onStop(signal, () => {
            finishDrag();
            clearSuppressDragClick();
        });
    }

    // ---- Feature: long-press fullscreen button ---------------------------

    // Cancels a pending long press on a fullscreen button.
    function cancelLongPress() {
        clearTimeout(longPressTimer);
        longPressTimer = null;
        longPressState = null;
    }

    // Clears the release-suppression flag and its fallback timer.
    function clearSuppressRelease() {
        clearTimeout(suppressReleaseTimer);
        suppressReleaseTimer = null;
        suppressLongPressRelease = false;
    }

    // Finds a fullscreen button along the event path, including inside open shadow roots, while ignoring the fullscreen root, video containers, and the extension's own buttons.
    function findFullscreenButton(event) {
        const video = fullscreenEl && findVideo(fullscreenEl);
        const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
        for (const node of path) {
            if (node === fullscreenEl || node === document || node === window) break;
            if (!(node instanceof Element)) continue;
            if (buttonContainer && buttonContainer.contains(node)) return null;
            if (node.matches(FULLSCREEN_BUTTON_SELECTOR)) {
                if (video && node.contains(video)) continue;
                return node;
            }
        }
        return null;
    }

    // Tells the page to forget the finger of a long press that just triggered. The page never sees that finger lift, so its own hold timer would otherwise open its context menu.
    function abandonLongPressTouch() {
        const press = longPressState;
        const touch = firstTouch;
        firstPointer = null;
        firstTouch = null;
        if (!press || press.pointerType !== 'touch') return;
        abandonPagePointer(press.target, press.pointerId, press.x, press.y);
        if (touch) abandonPageTouch(touch.target, touch.touch);
    }

    // Starts the long-press timer when a primary pointer presses a fullscreen button.
    function onLongPressPointerDown(event) {
        if (!event.isTrusted) return;

        // Cancels an active long press if a second pointer touches down.
        if (longPressState && event.pointerId !== longPressState.pointerId) {
            cancelLongPress();
            return;
        }
        if (!event.isPrimary || event.button !== 0 || !findFullscreenButton(event)) return;

        cancelLongPress();
        clearSuppressRelease();
        longPressState = { pointerId: event.pointerId, pointerType: event.pointerType, target: event.target, x: event.clientX, y: event.clientY };
        longPressTimer = setTimeout(() => {
            longPressTimer = null;
            suppressLongPressRelease = true;
            if (navigator.vibrate) navigator.vibrate(LONG_PRESS_VIBRATION_MS);
            const mode = LONG_PRESS_ZOOM_MODES[settings.longPressAction];
            if (mode !== undefined) setZoom(zoomMode === ZOOM_NONE ? mode : ZOOM_NONE);
            abandonLongPressTouch();
        }, LONG_PRESS_MS);
    }

    // Cancels a pending long press if the pointer moves beyond the jitter tolerance before the timer completes.
    function onLongPressPointerMove(event) {
        if (!event.isTrusted) return;
        if (!longPressState || !longPressTimer || event.pointerId !== longPressState.pointerId) return;
        if (Math.hypot(event.clientX - longPressState.x, event.clientY - longPressState.y) > LONG_PRESS_MOVE_TOLERANCE) {
            cancelLongPress();
        }
    }

    // Ends a long-press interaction when the tracked pointer lifts or is cancelled, suppressing the release if the long press already triggered.
    function onLongPressPointerEnd(event) {
        if (!event.isTrusted) return;
        if (!longPressState || event.pointerId !== longPressState.pointerId) return;
        cancelLongPress();
        if (!suppressLongPressRelease) return;

        if (event.cancelable) event.preventDefault();
        event.stopPropagation();
        clearTimeout(suppressReleaseTimer);
        suppressReleaseTimer = setTimeout(clearSuppressRelease, LONG_PRESS_SUPPRESS_MS);
    }

    // Suppresses touchend and mouseup from reaching the fullscreen button immediately after a long press triggers.
    function onLongPressReleaseEvent(event) {
        if (!event.isTrusted || !suppressLongPressRelease) return;
        if (event.cancelable) event.preventDefault();
        event.stopPropagation();
    }

    // Suppresses the synthetic click that follows a triggered long press so the player does not exit fullscreen.
    function onLongPressClick(event) {
        if (!suppressLongPressRelease) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        clearSuppressRelease();
    }

    // Listens for long presses on fullscreen buttons across all websites.
    function startLongPress(signal) {
        listenCapture(fullscreenEl, 'pointerdown', onLongPressPointerDown, signal);
        listenCapture(fullscreenEl, 'pointermove', onLongPressPointerMove, signal);
        listenCapture(fullscreenEl, 'pointerup', onLongPressPointerEnd, signal, false);
        listenCapture(fullscreenEl, 'pointercancel', onLongPressPointerEnd, signal);
        listenCapture(fullscreenEl, 'touchend', onLongPressReleaseEvent, signal, false);
        listenCapture(fullscreenEl, 'mouseup', onLongPressReleaseEvent, signal);
        listenCapture(fullscreenEl, 'click', onLongPressClick, signal, false);

        onStop(signal, () => {
            cancelLongPress();
            clearSuppressRelease();
        });
    }

    // ---- Feature: ghost event guard --------------------------------------

    // Extends the time during which ghost events are swallowed.
    function armGhostGuard() {
        ghostGuardUntil = performance.now() + GESTURE_SUPPRESS_MS;
    }

    // Swallows the context menus and clicks that the browser synthesizes from touch gestures that the extension owns.
    // A pinch or two-finger hold hides its touch events from the page, which also hides the finger movement from the browser's own gesture detection.
    // The browser then reports a long press 500 ms in, or a tap when the fingers lift, and players such as YouTube's desktop player answer with their own menu or a play/pause.
    // Context menus are also swallowed while a long press on a fullscreen button is pending or has just triggered.
    function onGhostEvent(event) {
        if (!event.isTrusted) return;
        if (buttonContainer && event.target instanceof Node && buttonContainer.contains(event.target)) return;
        const afterGesture = performance.now() < ghostGuardUntil;
        const duringHold = Boolean(twoFingerHoldTimer);
        const duringLongPress = event.type === 'contextmenu' && Boolean(longPressState || suppressLongPressRelease);
        if (!afterGesture && !duringHold && !duringLongPress) return;
        if (event.cancelable) event.preventDefault();
        event.stopImmediatePropagation();
    }

    // Listens on the window, which is the first place that an event reaches in the capture phase.
    // Players register their own capturing listeners on the fullscreen element or on its ancestors, and a listener there would run before one on the fullscreen element.
    function startGhostGuard(signal) {
        for (const type of GHOST_EVENT_TYPES) listenCapture(window, type, onGhostEvent, signal, false);
        onStop(signal, () => {
            ghostGuardUntil = 0;
        });
    }

    // ---- Feature: on-screen buttons --------------------------------------

    // Tells whether any touch finger is currently pressing the screen.
    function isUiTouchDown() {
        return activeUiTouchPointers.size > 0 || activeUiDomTouches > 0;
    }

    // Enables or disables pointer events on every on-screen button and slider element.
    function setControlsInteractive(interactive) {
        if (!buttonContainer) return;
        const value = interactive ? 'auto' : 'none';
        for (const child of buttonContainer.children) {
            child.style.pointerEvents = value;
        }
    }

    // Records an interaction and makes sure that a timer is running that will hide the buttons later.
    function markActivity() {
        lastActivityTime = performance.now();
        if (!hideTimer) hideTimer = setTimeout(onHideTimer, UI_HIDE_DELAY);
    }

    // Hides the buttons once the interaction delay has passed, unless the pointer, keyboard focus, or slider drag is active on them.
    function onHideTimer() {
        hideTimer = null;
        if (!buttonContainer) return;
        const remaining = UI_HIDE_DELAY - (performance.now() - lastActivityTime);
        if (remaining > 0) {
            hideTimer = setTimeout(onHideTimer, remaining);
            return;
        }
        const isHoveredOrFocused = lastInputWasTouch
            ? buttonContainer.matches(':focus-within')
            : buttonContainer.matches(':hover, :focus-within');
        if (isHoveredOrFocused || sliderDragging) return;
        buttonsVisible = false;
        setControlsInteractive(false);
        buttonContainer.style.opacity = '0';
        buttonContainer.style.visibility = 'hidden';
    }

    // Reveals the buttons and restarts the countdown that hides them.
    function showButtons() {
        if (!buttonContainer) return;
        buttonsVisible = true;
        setControlsInteractive(true);
        buttonContainer.style.opacity = '1';
        buttonContainer.style.visibility = 'visible';
        markActivity();
    }

    // Updates the visual fill and thumb position of the Freeform Zoom vertical slider using a logarithmic scale.
    function updateFreeformSlider() {
        if (!sliderFillEl || !sliderThumbEl) return;
        const ratio = clampValue(
            Math.log(freeformScale / FREEFORM_MIN_ZOOM) / Math.log(FREEFORM_MAX_ZOOM / FREEFORM_MIN_ZOOM),
            0,
            1
        );
        const pct = `${ratio * 100}%`;
        sliderFillEl.style.height = pct;
        sliderThumbEl.style.bottom = pct;
    }

    // Creates the vertical zoom slider shown below the Reset button in Freeform Zoom mode.
    function createFreeformSlider() {
        const wrapper = document.createElement('div');
        wrapper.style.cssText = SLIDER_WRAPPER_STYLE;
        wrapper.setAttribute('role', 'slider');
        wrapper.setAttribute('aria-label', 'Freeform Zoom level');
        wrapper.setAttribute('aria-valuemin', String(FREEFORM_MIN_ZOOM));
        wrapper.setAttribute('aria-valuemax', String(FREEFORM_MAX_ZOOM));
        wrapper.setAttribute('aria-valuenow', String(freeformScale));
        wrapper.tabIndex = 0;

        const track = document.createElement('div');
        track.style.cssText = SLIDER_TRACK_STYLE;

        const fill = document.createElement('div');
        fill.style.cssText = SLIDER_FILL_STYLE;

        const thumb = document.createElement('div');
        thumb.style.cssText = SLIDER_THUMB_STYLE;

        track.appendChild(fill);
        track.appendChild(thumb);
        wrapper.appendChild(track);

        sliderFillEl = fill;
        sliderThumbEl = thumb;
        updateFreeformSlider();

        function applyClientY(clientY) {
            const rect = track.getBoundingClientRect();
            if (!rect.height) return;
            const ratio = clampValue((rect.bottom - clientY) / rect.height, 0, 1);
            const nextScale = FREEFORM_MIN_ZOOM * Math.pow(FREEFORM_MAX_ZOOM / FREEFORM_MIN_ZOOM, ratio);
            wrapper.setAttribute('aria-valuenow', nextScale.toFixed(2));
            const video = fullscreenEl && findVideo(fullscreenEl);
            const geom = video && getFreeformGeometry(video, freeformScale);
            const curPxX = geom ? freeformNormX * geom.unscaledWidth : 0;
            const curPxY = geom ? freeformNormY * geom.unscaledHeight : 0;
            applyFreeformTransform(nextScale, curPxX, curPxY);
        }

        const highlight = (event) => {
            if (unhideTapPending) return;
            if (event.type === 'mouseenter' && lastInputWasTouch) return;
            wrapper.style.opacity = '1';
            showButtons();
        };
        const dim = () => {
            if (!sliderDragging) wrapper.style.opacity = '0.4';
            markActivity();
        };
        for (const type of ['mouseenter', 'focus']) wrapper.addEventListener(type, highlight);
        for (const type of ['mouseleave', 'blur']) wrapper.addEventListener(type, dim);

        wrapper.addEventListener('pointerdown', (event) => {
            if (!event.isTrusted || (event.pointerType === 'mouse' && event.button !== 0)) return;
            if (unhideTapPending) return;
            event.preventDefault();
            event.stopPropagation();
            wrapper.setPointerCapture(event.pointerId);
            sliderDragging = true;
            wrapper.style.opacity = '1';
            showButtons();
            applyClientY(event.clientY);
        });

        wrapper.addEventListener('pointermove', (event) => {
            if (!sliderDragging) return;
            event.preventDefault();
            event.stopPropagation();
            showButtons();
            applyClientY(event.clientY);
        });

        const endSliderDrag = (event) => {
            if (!sliderDragging) return;
            if (event.cancelable) event.preventDefault();
            event.stopPropagation();
            sliderDragging = false;
            if (lastInputWasTouch) wrapper.blur();
            const isHoveredOrFocused = lastInputWasTouch
                ? wrapper.matches(':focus-within')
                : wrapper.matches(':hover, :focus-within');
            if (!isHoveredOrFocused) wrapper.style.opacity = '0.4';
            markActivity();
        };
        wrapper.addEventListener('pointerup', endSliderDrag);
        wrapper.addEventListener('pointercancel', endSliderDrag);

        for (const type of ['click', 'mousedown', 'mouseup', 'touchstart', 'touchmove', 'touchend']) {
            wrapper.addEventListener(type, (event) => event.stopPropagation(), { passive: false });
        }

        return wrapper;
    }

    // Creates the on-screen button that selects a zoom mode.
    function createButton(mode) {
        const { label, icon } = BUTTON_DEFINITIONS[mode];
        const button = document.createElement('button');
        button.style.cssText = BUTTON_STYLE;
        button.innerHTML = icon;
        const text = document.createElement('span');
        text.textContent = label;
        text.style.cssText = 'pointer-events: none; user-select: none; -webkit-user-select: none;';
        button.appendChild(text);

        // Highlights the button while the pointer or the keyboard focus is on it, and dims it afterwards.
        const highlight = (event) => {
            if (unhideTapPending) return;
            if (event.type === 'mouseenter' && lastInputWasTouch) return;
            button.style.opacity = '1';
            showButtons();
        };
        const dim = () => {
            button.style.opacity = '0.4';
            markActivity();
        };
        for (const type of ['mouseenter', 'focus']) button.addEventListener(type, highlight);
        for (const type of ['mouseleave', 'blur']) button.addEventListener(type, dim);

        // Applies the zoom mode of the button without letting the page see the click.
        button.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            if (unhideTapPending) {
                unhideTapPending = false;
                return;
            }
            if (lastInputWasTouch) button.blur();
            showButtons();
            setZoom(mode);
        });
        return button;
    }

    // Shows the buttons that fit the current state: the reset button while zoomed (plus the vertical slider in Freeform Zoom mode),
    // otherwise every available zoom option with Freeform Zoom below Fill Screen and Remove Letterboxing.
    // The buttons are rebuilt only when this set changes, so that hover, focus, and slider dragging survive unrelated updates.
    function updateButtons() {
        if (!buttonContainer) return;
        const video = findVideo(fullscreenEl);
        const isFreeform = zoomMode === ZOOM_FREEFORM;
        const modes = zoomMode !== ZOOM_NONE
            ? [ZOOM_NONE]
            : [ZOOM_FILL, ZOOM_LETTERBOX, ZOOM_FREEFORM].filter(
                (mode) => video && (mode === ZOOM_FREEFORM || getZoomScale(mode, video) > ZOOM_THRESHOLD)
            );
        const key = `${modes.join()}|${isFreeform ? 1 : 0}`;
        if (buttonContainer.dataset.modes === key) {
            if (isFreeform) updateFreeformSlider();
            return;
        }
        buttonContainer.dataset.modes = key;
        sliderFillEl = null;
        sliderThumbEl = null;
        sliderDragging = false;
        const children = modes.map(createButton);
        if (isFreeform) children.push(createFreeformSlider());
        buttonContainer.replaceChildren(...children);
        setControlsInteractive(buttonsVisible);
    }

    // Adds the on-screen buttons to the fullscreen element. Stopping it removes them again.
    function startButtons(signal) {
        buttonContainer = document.createElement('div');
        buttonContainer.style.cssText = BUTTON_CONTAINER_STYLE;
        fullscreenEl.appendChild(buttonContainer);

        // Swallow any activation or highlight events on controls during a touch tap that only unhides them.
        for (const type of ['pointerdown', 'touchstart', 'mousedown', 'mouseup', 'click']) {
            buttonContainer.addEventListener(type, (event) => {
                if (!unhideTapPending) return;
                event.preventDefault();
                event.stopImmediatePropagation();
                if (event.type === 'click') unhideTapPending = false;
            }, { capture: true, passive: false, signal });
        }

        // Prevent text selection, context menus, and drag behavior across all on-screen controls.
        for (const type of ['selectstart', 'contextmenu', 'dragstart']) {
            buttonContainer.addEventListener(type, (event) => event.preventDefault(), { signal });
        }

        listenCapture(document, 'pointerdown', (event) => {
            if (!event.isTrusted) return;
            if (event.pointerType === 'touch' || event.pointerType === 'pen') {
                lastInputWasTouch = true;
                const wasTouchDown = isUiTouchDown();
                activeUiTouchPointers.add(event.pointerId);
                if (!wasTouchDown) unhideTapPending = !buttonsVisible;
            } else {
                lastInputWasTouch = false;
                unhideTapPending = false;
            }
            showButtons();
        }, signal);

        listenCapture(document, 'touchstart', (event) => {
            if (!event.isTrusted) return;
            lastInputWasTouch = true;
            const wasTouchDown = isUiTouchDown();
            activeUiDomTouches = event.touches.length;
            if (!wasTouchDown) unhideTapPending = !buttonsVisible;
            showButtons();
        }, signal);

        listenCapture(document, 'pointerup', (event) => {
            if (!event.isTrusted) return;
            if (event.pointerType === 'touch' || event.pointerType === 'pen') {
                activeUiTouchPointers.delete(event.pointerId);
            }
        }, signal);

        listenCapture(document, 'pointercancel', (event) => {
            if (!event.isTrusted) return;
            if (event.pointerType === 'touch' || event.pointerType === 'pen') {
                activeUiTouchPointers.delete(event.pointerId);
            }
        }, signal);

        listenCapture(document, 'touchend', (event) => {
            if (!event.isTrusted) return;
            activeUiDomTouches = event.touches.length;
        }, signal);

        listenCapture(document, 'touchcancel', (event) => {
            if (!event.isTrusted) return;
            activeUiDomTouches = event.touches.length;
        }, signal);

        listenCapture(document, 'mousemove', (event) => {
            if (!event.isTrusted) return;
            if (!isUiTouchDown() && !unhideTapPending) {
                lastInputWasTouch = false;
            }
            showButtons();
        }, signal);

        listenCapture(document, 'keydown', (event) => {
            if (!event.isTrusted) return;
            lastInputWasTouch = false;
            unhideTapPending = false;
            showButtons();
        }, signal);

        listenCapture(document, 'click', (event) => {
            if (!event.isTrusted || !unhideTapPending) return;
            if (buttonContainer && event.target instanceof Node && buttonContainer.contains(event.target)) {
                event.preventDefault();
                event.stopImmediatePropagation();
            }
            unhideTapPending = false;
        }, signal, false);

        updateButtons();
        showButtons();

        onStop(signal, () => {
            clearTimeout(hideTimer);
            hideTimer = null;
            sliderFillEl = null;
            sliderThumbEl = null;
            sliderDragging = false;
            buttonsVisible = false;
            unhideTapPending = false;
            lastInputWasTouch = false;
            activeUiTouchPointers.clear();
            activeUiDomTouches = 0;
            buttonContainer.remove();
            buttonContainer = null;
        });
    }

    // ---- Fullscreen lifecycle --------------------------------------------

    // Starts working on a fullscreen element that contains a video. Any automatic zoom (Auto fill or Remember) is applied instantly when supported.
    // A video that does not qualify for automatic zoom is simply left alone.
    function enterFullscreen(root) {
        fullscreenEl = root;
        zoomMode = ZOOM_NONE;
        pendingZoomMode = getInitialPendingZoom();
        syncFeatures();
        refreshZoom();
    }

    // Stops working on the fullscreen element, which restores everything that was modified on the page.
    function exitFullscreen() {
        if (!fullscreenEl) return;
        fullscreenEl = null;
        zoomMode = ZOOM_NONE;
        pendingZoomMode = ZOOM_NONE;
        appliedFreeformScale = 1;
        syncFeatures();
    }

    // Reacts to every fullscreen change by restoring the page and, if a video is fullscreen now, starting over with it.
    function onFullscreenChange() {
        exitFullscreen();
        const root = document.fullscreenElement;
        if (root && findVideo(root)) enterFullscreen(root);
    }

    // Watches for fullscreen changes while the extension is enabled on this site. Stopping it also restores the page.
    function startFullscreenListener(signal) {
        document.addEventListener('fullscreenchange', onFullscreenChange, { signal });
        onStop(signal, exitFullscreen);
        if (document.fullscreenElement) onFullscreenChange();
    }

    // ---- Settings --------------------------------------------------------

    // Applies a freshly loaded settings object to every part of the content script.
    function applySettings(loadedSettings) {
        const previousFillMode = settings ? settings.fillMode : null;
        settings = loadedSettings;
        const siteEnabled = isSiteEnabled();
        if (fullscreenEl && previousFillMode !== null && previousFillMode !== settings.fillMode && zoomMode === ZOOM_NONE) {
            pendingZoomMode = getInitialPendingZoom();
        }
        syncFeature(startViewport, siteEnabled && settings.centerVideos);
        syncFeature(startFullscreenListener, siteEnabled);
        syncFeatures();
        refreshZoom();

        // Tells the page world whether background play is enabled for this site.
        backgroundPlayEnabled = isBackgroundPlayEnabled(siteEnabled);
        sendBackgroundPlayState();
    }

    // ---- Messages and boot -----------------------------------------------

    // Toggles the zoom that a keyboard command stands for, but only while a video is fullscreen.
    chrome.runtime.onMessage.addListener((message) => {
        const mode = COMMAND_ZOOM_MODES[message && message.command];
        if (mode === undefined || !fullscreenEl) return;
        toggleZoom(mode);
    });

    // Follows the remembered zoom mode, and reloads and reapplies every setting whenever any other stored value changes.
    // The zoom mode changes on every zoom, and reapplying the settings would refresh the zoom and cut its animation short, so a change to it alone never reloads the settings.
    chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== 'local') return;
        if (LAST_ZOOM_STORAGE_KEY in changes) lastZoomMode = toZoomMode(changes[LAST_ZOOM_STORAGE_KEY].newValue);
        if (Object.keys(changes).some((key) => key !== LAST_ZOOM_STORAGE_KEY)) loadSettings(applySettings);
    });

    // Answers the page world when it asks for the state, which happens if it started after the settings had already loaded.
    window.addEventListener(BACKGROUND_PLAY_REQUEST_EVENT, sendBackgroundPlayState);

    // Loads the remembered zoom mode first, so that a video that is already fullscreen when the script starts can use it, and then loads and applies the stored settings.
    chrome.storage.local.get(LAST_ZOOM_STORAGE_KEY, (result) => {
        lastZoomMode = toZoomMode(result && result[LAST_ZOOM_STORAGE_KEY]);
        loadSettings(applySettings);
    });
})();