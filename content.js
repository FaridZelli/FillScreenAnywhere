// Fill Screen Anywhere: content script.
// It runs in the extension world of every frame after defaults.js, whose constants and functions it relies on.
// Background play lives in page-visibility-api.js and Auto-rotate lives in screen-orientation-api.js, both running in the page world. This script establishes authenticated per-frame channels at document_start to tell them whether each feature is enabled on the current site.

(function () {
    'use strict';

    // ---- Zoom modes ------------------------------------------------------

    // Identifies the zoom mode in which the video shows at its natural size.
    const ZOOM_NONE = 'none';

    // Identifies the zoom mode in which one of the Fill Screen levels is applied.
    const ZOOM_FILL = 'fill';

    // Identifies the Freeform Zoom mode, in which the user chooses the scale and the pan freely.
    const ZOOM_FREEFORM = 'freeform';

    // ---- Event names -----------------------------------------------------

    // Names the one-time startup handshake events shared with page-visibility-api.js. Both files must use the same names.
    const BACKGROUND_PLAY_INIT_EVENT = 'fill-screen-anywhere:background-play-init';
    const BACKGROUND_PLAY_REQUEST_EVENT = 'fill-screen-anywhere:background-play-request';

    // Names the one-time startup handshake events shared with screen-orientation-api.js. Both files must use the same names.
    const AUTO_ROTATE_INIT_EVENT = 'fill-screen-anywhere:auto-rotate-init';
    const AUTO_ROTATE_REQUEST_EVENT = 'fill-screen-anywhere:auto-rotate-request';

    // Lists the events that the browser synthesizes from a touch gesture and that pages read as a right click, a tap, or a click.
    const GHOST_EVENT_TYPES = ['contextmenu', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick'];

    // ---- Core state ------------------------------------------------------

    // Stores the lowercase hostname of the current frame, which is used for site matching.
    const hostname = location.hostname.toLowerCase();

    // Holds the loaded settings, which are the single source of truth for every setting.
    let settings = null;

    // Holds the element that is currently fullscreen. It is null when no fullscreen video is playing, and it is the only element the extension keeps.
    let fullscreenEl = null;

    // Holds the current zoom mode.
    let zoomMode = ZOOM_NONE;

    // Holds the identifier of the applied Fill Screen level in Fill Screen mode, or null in every other zoom mode.
    let fillLevel = null;

    // Holds the screen aspect ratio for which the current Fill Screen level was applied, or null outside Fill Screen mode.
    let appliedScreenRatio = null;

    // Holds the last known video aspect ratio in the current fullscreen session, used to detect mid-session video aspect ratio changes.
    let lastVideoRatio = null;

    // Tells whether the automatic zoom of Auto Fill or Remember still has to be applied in the current fullscreen session.
    let autoZoomPending = false;

    // Holds the remembered video and screen aspect ratios and Fill Screen level as { videoRatio, screenRatio, level }, or null when nothing is remembered.
    // It is kept in memory so that entering fullscreen can apply it instantly, and it follows the stored value across frames and tabs.
    let rememberedFill = null;

    // Holds the Freeform Zoom scale, the scale that is currently applied to the zoom target, and the pan as fractions of the unscaled video width and height.
    let freeformScale = FREEFORM_DEFAULT_ZOOM;
    let appliedFreeformScale = 1;
    let freeformNormX = 0;
    let freeformNormY = 0;

    // Holds the Fill Screen level and screen aspect ratio active before entering Freeform Zoom, so exiting Freeform Zoom can restore them.
    let freeformReturnFillLevel = null;
    let freeformReturnScreenRatio = null;

    // Holds the timer that restores the temporary zoom styles once the zoom-out animation ends.
    let zoomCleanupTimer = null;

    // Maps each running feature, identified by its start function, to the controller that stops it.
    const runningFeatures = new Map();

    // Maps each modified element to the original inline value and priority of every style property that was changed on it.
    const originalStyles = new Map();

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

    // Brings every fullscreen feature in line with the settings, with whether a fullscreen video is playing, and with the zoom mode.
    function syncFeatures() {
        const inFullscreen = Boolean(fullscreenEl);
        syncFeature(startSession, inFullscreen);
        syncFeature(startGhostGuard, inFullscreen);
        syncFeature(startGestures, inFullscreen && settings.pinchGestures);
        syncFeature(startLongPress, inFullscreen && settings.longPressAction !== 'off');
        syncFeature(startFreeformPan, inFullscreen && zoomMode === ZOOM_FREEFORM);
        syncFeature(startButtons, inFullscreen && (!settings.hideButtons || zoomMode === ZOOM_FREEFORM));
    }

    // ---- Site matching and page-world bridges ----------------------------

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
    // In Everywhere mode it follows the allow or deny list, while in Custom mode it uses its own domain list.
    function isBackgroundPlayEnabled(siteEnabled) {
        if (settings.backgroundPlay === 'everywhere') return siteEnabled;
        if (settings.backgroundPlay === 'custom') return settings.backgroundPlayList.some(hostMatches);
        return false;
    }

    // Generates a 128-bit random event name for an authenticated channel to a MAIN-world script.
    // Uses crypto.getRandomValues so it works on both HTTPS and plain HTTP origins.
    function createRandomChannelName() {
        const bytes = new Uint8Array(16);
        crypto.getRandomValues(bytes);
        let hex = '';
        for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
        return `fsa:${hex}`;
    }

    // Establishes a one-time authenticated event channel to a MAIN-world script that also runs at document_start.
    // The random channel name is exchanged synchronously before any page script executes, and both handshake listeners are removed immediately so page scripts cannot learn the channel or spoof state updates.
    function createPageBridge(initEvent, requestEvent) {
        const channel = createRandomChannelName();
        let latestState = null;

        function dispatchState() {
            if (latestState === null) return;
            window.dispatchEvent(new CustomEvent(channel, { detail: latestState }));
        }

        function sendHandshake() {
            // Returns true when the MAIN-world listener acknowledged receipt via preventDefault().
            return !window.dispatchEvent(new CustomEvent(initEvent, { detail: channel, cancelable: true }));
        }

        if (!sendHandshake()) {
            // The MAIN-world script has not run yet; answer its single startup request, then stop listening.
            window.addEventListener(requestEvent, (event) => {
                event.stopImmediatePropagation();
                sendHandshake();
                dispatchState();
            }, { capture: true, once: true });
        }

        return {
            send(state) {
                latestState = Boolean(state);
                dispatchState();
            },
        };
    }

    // Establishes both MAIN-world channels synchronously at document_start, ahead of all page scripts.
    const backgroundPlayBridge = createPageBridge(BACKGROUND_PLAY_INIT_EVENT, BACKGROUND_PLAY_REQUEST_EVENT);
    const autoRotateBridge = createPageBridge(AUTO_ROTATE_INIT_EVENT, AUTO_ROTATE_REQUEST_EVENT);

    // ---- Page helpers ----------------------------------------------------

    // Clamps a number between min and max.
    function clampValue(value, min, max) {
        return Math.min(max, Math.max(min, value));
    }

    // Tells whether two aspect ratios match within a small tolerance.
    function ratiosMatch(a, b) {
        return Math.abs(a - b) <= 0.01;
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

    // Returns the element that is scaled when zooming, which is a known video wrapper when present and the video itself otherwise.
    function getZoomTarget(video) {
        return video.closest(ZOOM_CONTAINER_SELECTOR) || video;
    }

    // Finds a fullscreen button along the event path, including inside open shadow roots.
    // The search stops at the fullscreen element, and it ignores video containers and the extension's own controls.
    function findFullscreenButton(event) {
        const video = fullscreenEl && findVideo(fullscreenEl);
        const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
        for (const node of path) {
            if (node === fullscreenEl || node === document || node === window) break;
            if (!(node instanceof Element)) continue;
            if (isInsideControls(node)) return null;
            if (node.matches(FULLSCREEN_BUTTON_SELECTOR)) {
                if (video && node.contains(video)) continue;
                return node;
            }
        }
        return null;
    }

    // Returns the distance in pixels between two touch points.
    function touchDistance(a, b) {
        return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    }

    // Plays haptic feedback on devices that support it.
    function vibrate(durationMs) {
        if (navigator.vibrate) navigator.vibrate(durationMs);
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

    // Every scale below is relative to the video as the player fits it into the screen, which is by its width on screens that are narrower than the video and by its height otherwise.

    // Returns the aspect ratios of the video and the screen, or null while either size is still unknown.
    function getRatios(video) {
        const { videoWidth, videoHeight } = video;
        const { innerWidth, innerHeight } = window;
        if (!videoWidth || !videoHeight || !innerWidth || !innerHeight) return null;
        return { videoRatio: videoWidth / videoHeight, screenRatio: innerWidth / innerHeight };
    }

    // Returns the available Fill Screen crop levels for the given aspect ratios as { id, index, scale } objects, sorted from the least to the most zoomed-in.
    // Base levels include filling the screen completely and, for 16:9 videos (within ASPECT_RATIO_TOLERANCE) on 4:3 and wider screens, filling the screen completely with letterboxed 21:9 content (3/4 frame height).
    // Complementary aspect ratio levels are added when More crop levels or Hide camera cutout is enabled, whenever a target aspect ratio falls strictly between the video and screen ratios, plus a 4/3 letterbox crop for 16:9 videos under More crop levels.
    // Any level whose scale does not exceed ZOOM_THRESHOLD, or is within ZOOM_THRESHOLD of the next level, is skipped in favor of the more zoomed-in level (or the earlier-defined level on an exact tie).
    function getFillLevels(ratios) {
        if (!ratios) return [];
        const { videoRatio, screenRatio } = ratios;
        const is16By9 = Math.abs(videoRatio - 16 / 9) < ASPECT_RATIO_TOLERANCE;
        const levels = [];

        const addLevel = (id, scale) => {
            if (scale > ZOOM_THRESHOLD) levels.push({ id, index: levels.length, scale });
        };

        const addAspectRatio = (id, targetRatio) => {
            if (screenRatio > videoRatio) {
                if (targetRatio > videoRatio && targetRatio < screenRatio) addLevel(id, targetRatio / videoRatio);
            } else if (screenRatio < videoRatio) {
                if (targetRatio < videoRatio && targetRatio > screenRatio) addLevel(id, videoRatio / targetRatio);
            }
        };

        // Base: fill the screen completely.
        addLevel('fill', Math.max(screenRatio / videoRatio, videoRatio / screenRatio));

        // Base: fill the screen completely with letterboxed 21:9 content inside a 16:9 video on 4:3 and wider screens.
        if (is16By9 && screenRatio >= 4 / 3) {
            const letterboxScale = screenRatio >= videoRatio
                ? Math.max(4 / 3, screenRatio / videoRatio)
                : (4 / 3) * (videoRatio / screenRatio);
            addLevel('letterbox-fill', letterboxScale);
        }

        // Complementary additions when More crop levels is enabled.
        if (settings.moreCropLevels) {
            addAspectRatio('16:9', 16 / 9);
            addAspectRatio('9:16', 9 / 16);
            addAspectRatio('5:2', 5 / 2);
            addAspectRatio('2:5', 2 / 5);
            addAspectRatio('1:1', 1);
            if (is16By9 && screenRatio >= 4 / 3) addLevel('letterbox-16:9', 4 / 3);
        }

        // Complementary additions when Hide camera cutout is enabled.
        if (settings.hideCameraCutout) {
            addAspectRatio('2:1', 2);
            addAspectRatio('1:2', 1 / 2);
        }

        levels.sort((a, b) => a.scale - b.scale || b.index - a.index);

        const available = [];
        for (const level of levels) {
            const previous = available[available.length - 1];
            if (previous && level.scale / previous.scale <= ZOOM_THRESHOLD) available.pop();
            available.push(level);
        }
        return available;
    }

    // Returns the scale of a Fill Screen level, or one when the ratios are unknown or the level is not available.
    function getFillLevelScale(id, ratios) {
        const level = getFillLevels(ratios).find((candidate) => candidate.id === id);
        return level ? level.scale : 1;
    }

    // Returns the scale of the applied Fill Screen level, or one outside Fill Screen mode.
    function getCurrentFillScale(ratios) {
        return zoomMode === ZOOM_FILL ? getFillLevelScale(fillLevel, ratios) : 1;
    }

    // Returns the first available Fill Screen level that is more zoomed-in than the current zoom, or null when the last level has been reached.
    // Levels are compared by scale, so this also works when a screen rotation has made the applied level unavailable.
    function getNextFillLevel(video) {
        const ratios = getRatios(video);
        const currentScale = getCurrentFillScale(ratios);
        return getFillLevels(ratios).find((level) => level.scale / currentScale > ZOOM_THRESHOLD) || null;
    }

    // Returns the last available Fill Screen level that is less zoomed-in than the current zoom, or null when the step back leads to no zoom at all.
    function getPreviousFillLevel(video) {
        const ratios = getRatios(video);
        const currentScale = getCurrentFillScale(ratios);
        const lowerLevels = getFillLevels(ratios).filter((level) => currentScale / level.scale > ZOOM_THRESHOLD);
        return lowerLevels.length ? lowerLevels[lowerLevels.length - 1] : null;
    }

    // Returns the scale that a zoom mode, with the given Fill Screen level in Fill Screen mode, would apply to the video.
    function getZoomScale(mode, level, video) {
        if (mode === ZOOM_FILL) return getFillLevelScale(level, getRatios(video));
        if (mode === ZOOM_FREEFORM) return freeformScale;
        return 1;
    }

    // Returns the transform origin that keeps the center of the video fixed while the zoom target scales, or null when the video has no size.
    function getZoomOrigin(video, target) {
        const videoRect = video.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        if (!videoRect.width || !videoRect.height) return null;
        const x = videoRect.left + videoRect.width / 2 - targetRect.left;
        const y = videoRect.top + videoRect.height / 2 - targetRect.top;
        return `${x}px ${y}px`;
    }

    // ---- Freeform Zoom geometry ------------------------------------------

    // Returns the unscaled video size and the largest pan offsets, in pixels, at which the video still covers the screen at the given scale, or null when the video has no size.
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

    // Returns the current Freeform Zoom pan in pixels for the given geometry.
    function getFreeformPan(geom) {
        return { x: freeformNormX * geom.unscaledWidth, y: freeformNormY * geom.unscaledHeight };
    }

    // Clamps a Freeform Zoom pan, in pixels, to the given geometry, stores it as fractions of the unscaled video size, and returns the CSS transform for it at the given scale.
    function setFreeformPan(geom, scale, x, y) {
        const clampedX = clampValue(x, -geom.maxPanX, geom.maxPanX);
        const clampedY = clampValue(y, -geom.maxPanY, geom.maxPanY);
        freeformNormX = clampedX / geom.unscaledWidth;
        freeformNormY = clampedY / geom.unscaledHeight;
        return `translate(${clampedX}px, ${clampedY}px) scale(${scale})`;
    }

    // Resets the Freeform Zoom scale and pan to their defaults.
    function resetFreeformState() {
        freeformScale = FREEFORM_DEFAULT_ZOOM;
        appliedFreeformScale = 1;
        freeformNormX = 0;
        freeformNormY = 0;
    }

    // Forgets any Fill Screen level saved to restore when exiting Freeform Zoom.
    function clearFreeformReturnState() {
        freeformReturnFillLevel = null;
        freeformReturnScreenRatio = null;
    }

    // ---- Zoom application ------------------------------------------------

    // Sets the zoom transform of the target. Browsers force `transform: none !important` on fullscreen elements,
    // so a target that is one itself is zoomed with the individual `scale` and `translate` properties instead.
    function setZoomTransform(target, transform) {
        if (!target.matches(':fullscreen')) {
            setStyle(target, 'transform', transform);
            return;
        }
        const scale = /scale\(([^)]+)\)/.exec(transform);
        const translate = /translate\(([^)]+)\)/.exec(transform);
        setStyle(target, 'scale', scale ? scale[1] : '1');
        setStyle(target, 'translate', translate ? translate[1].replace(',', '') : '0px');
    }

    // Returns the zoom that is currently visible on the target, as a transform string.
    function getVisibleTransform(target) {
        const style = getComputedStyle(target);
        if (!target.matches(':fullscreen')) return style.transform;
        if (style.scale === 'none') return 'none';
        const [x = '0px', y = '0px'] = style.translate === 'none' ? [] : style.translate.split(' ');
        return `translate(${x}, ${y}) scale(${style.scale.split(' ')[0]})`;
    }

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
        restoreStyle(target, 'scale');
        restoreStyle(target, 'translate');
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

    // Returns the CSS transform of a zoom mode at the given scale. Freeform Zoom keeps its pan, clamped to the new scale.
    // It must be called while the zoom target has no transform, because the Freeform Zoom geometry is measured at the natural size.
    function getZoomTransform(mode, video, scale) {
        const geom = mode === ZOOM_FREEFORM && getFreeformGeometry(video, scale);
        if (!geom) return `scale(${scale})`;
        const pan = getFreeformPan(geom);
        return setFreeformPan(geom, scale, pan.x, pan.y);
    }

    // Applies a zoom mode, with the given Fill Screen level in Fill Screen mode, to the fullscreen video.
    // A Fill Screen level whose scale does not exceed ZOOM_THRESHOLD leaves the video unzoomed, while Freeform Zoom always applies, even at a scale of one.
    // An animated zoom starts from the transform that is currently visible, so that a zoom change in the middle of an animation stays smooth.
    function applyZoom(mode, level, animate) {
        const video = fullscreenEl && findVideo(fullscreenEl);
        if (!video) return;
        const target = getZoomTarget(video);
        const ratios = getRatios(video);
        const scale = getZoomScale(mode, level, video);
        const wasZoomed = zoomMode !== ZOOM_NONE;
        const shouldZoom = mode === ZOOM_FREEFORM || scale > ZOOM_THRESHOLD;
        clearTimeout(zoomCleanupTimer);
        zoomCleanupTimer = null;

        // Captures the visible transform, then removes it to measure the transform origin at the natural size.
        let previousTransform = null;
        let origin = null;
        if (shouldZoom) {
            previousTransform = getVisibleTransform(target);
            setStyle(target, 'transition', 'none');
            setZoomTransform(target, 'none');
            appliedFreeformScale = 1;
            origin = getZoomOrigin(video, target);
        }
        const hasPreviousTransform = Boolean(previousTransform) && previousTransform !== 'none';

        if (origin) {
            if (mode === ZOOM_FREEFORM) cancelTwoFingerHold();
            setStyle(target, 'transform-origin', origin, true);
            const nextTransform = getZoomTransform(mode, video, scale);
            if (animate) {
                if (hasPreviousTransform) setZoomTransform(target, previousTransform);
                void target.offsetWidth;
                setStyle(target, 'transition', ZOOM_TRANSITION);
            }
            setZoomTransform(target, nextTransform);
            appliedFreeformScale = mode === ZOOM_FREEFORM ? scale : 1;
            zoomMode = mode;
            fillLevel = mode === ZOOM_FILL ? level : null;
            appliedScreenRatio = mode === ZOOM_FILL && ratios ? ratios.screenRatio : null;
        } else {
            // Leaves the video unzoomed and undoes the changes that were made for measuring.
            if (hasPreviousTransform) setZoomTransform(target, previousTransform);
            appliedFreeformScale = 1;
            zoomMode = ZOOM_NONE;
            fillLevel = null;
            appliedScreenRatio = null;
            if (wasZoomed || shouldZoom) clearZoom(target, animate && wasZoomed);
        }
        syncFeatures();
        updateButtons();
    }

    // Applies a new Freeform Zoom scale and pan, in pixels, directly and without animation.
    function applyFreeformTransform(nextScale, x, y) {
        const video = fullscreenEl && findVideo(fullscreenEl);
        if (!video) return;
        const target = getZoomTarget(video);
        const scale = clampValue(nextScale, FREEFORM_MIN_ZOOM, FREEFORM_MAX_ZOOM);
        const geom = getFreeformGeometry(video, scale);
        if (!geom) return;

        clearTimeout(zoomCleanupTimer);
        zoomCleanupTimer = null;
        setStyle(target, 'transition', 'none');
        setZoomTransform(target, setFreeformPan(geom, scale, x, y));
        freeformScale = scale;
        appliedFreeformScale = scale;
        updateFreeformSlider();
    }

    // ---- Remember --------------------------------------------------------

    // Turns a stored value into a remembered Fill Screen level, or null when it is missing or invalid, so that corrupted storage never reaches the extension.
    function toRememberedFill(value) {
        if (!value || typeof value !== 'object') return null;
        const { videoRatio, screenRatio, level } = value;
        if (
            !Number.isFinite(videoRatio) || videoRatio <= 0 ||
            !Number.isFinite(screenRatio) || screenRatio <= 0 ||
            typeof level !== 'string' || !level
        ) return null;
        return { videoRatio, screenRatio, level };
    }

    // Stores a remembered Fill Screen level, or removes it when the value is null. Removing nothing writes nothing.
    function setRememberedFill(value) {
        if (!value && !rememberedFill) return;
        rememberedFill = value;
        if (value) {
            chrome.storage.local.set({ [REMEMBERED_FILL_STORAGE_KEY]: value });
        } else {
            chrome.storage.local.remove(REMEMBERED_FILL_STORAGE_KEY);
        }
    }

    // Updates the remembered Fill Screen level after a zoom that the user requested. Nothing is stored outside Remember mode.
    // A newly applied Fill Screen level is stored together with the video and screen aspect ratios, and a reset from a Fill Screen level clears it.
    // Freeform Zoom never affects the remembered level, so entering or leaving it changes nothing.
    function rememberFillLevel(previousMode, previousLevel) {
        if (settings.fillMode !== 'remember') return;
        if (previousMode === ZOOM_FREEFORM || zoomMode === ZOOM_FREEFORM) return;
        if (zoomMode === ZOOM_FILL && (previousMode !== ZOOM_FILL || previousLevel !== fillLevel)) {
            const ratios = getRatios(findVideo(fullscreenEl));
            if (ratios) setRememberedFill({ videoRatio: ratios.videoRatio, screenRatio: ratios.screenRatio, level: fillLevel });
        } else if (zoomMode === ZOOM_NONE && previousMode === ZOOM_FILL) {
            setRememberedFill(null);
        }
    }

    // ---- Zoom actions ----------------------------------------------------

    // Applies a zoom that the user requested, with the zoom animation if it is enabled, and cancels any pending automatic zoom.
    // Entering Freeform Zoom remembers any active Fill Screen level so exiting Freeform Zoom can restore it.
    // Entering or leaving Freeform Zoom starts it over from its default scale and a centered pan.
    function setZoom(mode, level = null) {
        cancelAutoZoom();
        const previousMode = zoomMode;
        const previousLevel = fillLevel;
        if (mode === ZOOM_FREEFORM && previousMode !== ZOOM_FREEFORM) {
            freeformReturnFillLevel = previousMode === ZOOM_FILL ? previousLevel : null;
            freeformReturnScreenRatio = previousMode === ZOOM_FILL ? appliedScreenRatio : null;
        }
        if ((mode === ZOOM_FREEFORM) !== (previousMode === ZOOM_FREEFORM)) resetFreeformState();
        applyZoom(mode, level, settings.zoomAnimation);
        if (zoomMode !== ZOOM_FREEFORM) clearFreeformReturnState();
        rememberFillLevel(previousMode, previousLevel);
    }

    // Returns the video to its natural size.
    function resetZoom() {
        setZoom(ZOOM_NONE);
    }

    // Leaves Freeform Zoom and restores the Fill Screen level that was active before entering it, unless the video or screen aspect ratio changed in the meantime.
    function exitFreeformZoom() {
        if (zoomMode !== ZOOM_FREEFORM) return;
        const returnLevel = freeformReturnFillLevel;
        const returnScreenRatio = freeformReturnScreenRatio;
        clearFreeformReturnState();

        if (returnLevel) {
            const video = fullscreenEl && findVideo(fullscreenEl);
            const ratios = video && getRatios(video);
            if (ratios && (returnScreenRatio === null || ratiosMatch(ratios.screenRatio, returnScreenRatio))) {
                setZoom(ZOOM_FILL, returnLevel);
                return;
            }
        }

        setZoom(ZOOM_NONE);
        if (returnLevel && settings.fillMode !== 'manual') {
            armAutoZoom();
            const video = fullscreenEl && findVideo(fullscreenEl);
            if (video) applyAutoZoom(video);
        }
    }

    // Steps forward to the next Fill Screen level, and returns whether one was available. It does nothing in Freeform Zoom.
    function zoomIn() {
        if (zoomMode === ZOOM_FREEFORM) return false;
        const video = fullscreenEl && findVideo(fullscreenEl);
        const nextLevel = video && getNextFillLevel(video);
        if (!nextLevel) return false;
        setZoom(ZOOM_FILL, nextLevel.id);
        return true;
    }

    // Steps back to the previous Fill Screen level, or to no zoom from the first level, and returns whether it did. It only acts in Fill Screen mode.
    function zoomOut() {
        if (zoomMode !== ZOOM_FILL) return false;
        const video = findVideo(fullscreenEl);
        const previousLevel = video && getPreviousFillLevel(video);
        if (previousLevel) {
            setZoom(ZOOM_FILL, previousLevel.id);
        } else {
            resetZoom();
        }
        return true;
    }

    // Cycles through the Fill Screen levels and resets the zoom once the last level has been reached. In Freeform Zoom, it exits back to the previous zoom state.
    function cycleFillScreen() {
        if (zoomMode === ZOOM_FREEFORM) {
            exitFreeformZoom();
            return;
        }
        if (zoomIn()) return;
        if (zoomMode !== ZOOM_NONE) resetZoom();
    }

    // Enters Freeform Zoom from any other zoom mode, and restores the previous zoom state when Freeform Zoom is already active.
    function toggleFreeformZoom() {
        if (zoomMode === ZOOM_FREEFORM) {
            exitFreeformZoom();
        } else {
            setZoom(ZOOM_FREEFORM);
        }
    }

    // Maps each value of the long-press setting to the zoom action that it performs.
    const LONG_PRESS_ACTIONS = new Map([
        [ACTION_FILL_SCREEN, cycleFillScreen],
        [ACTION_FREEFORM_ZOOM, toggleFreeformZoom],
    ]);

    // ---- Automatic zoom --------------------------------------------------

    // Starts waiting for the automatic zoom of Auto Fill or Remember. Manual mode has no automatic zoom.
    function armAutoZoom() {
        autoZoomPending = settings.fillMode !== 'manual';
    }

    // Stops waiting for an automatic zoom.
    function cancelAutoZoom() {
        autoZoomPending = false;
    }

    // Applies the pending automatic zoom, without animation, as soon as it is available for the video, and returns whether it did.
    // Auto Fill applies the first available Fill Screen level, but only while its scale is at most AUTO_FILL_MAX_SCALE.
    // Remember clears the remembered level whenever the video aspect ratio differs. When only the screen aspect ratio differs (e.g., after a rotation), it keeps the remembered level and waits to restore it if the screen returns to its original aspect ratio.
    // When both aspect ratios match, it applies the remembered level if available, and clears it otherwise.
    function applyAutoZoom(video) {
        const ratios = getRatios(video);
        if (!ratios) return false;

        let level = null;
        if (settings.fillMode === 'auto') {
            level = getFillLevels(ratios)[0];
            if (level && level.scale > AUTO_FILL_MAX_SCALE + AUTO_FILL_EPSILON) level = null;
        } else if (settings.fillMode === 'remember' && rememberedFill) {
            if (!ratiosMatch(ratios.videoRatio, rememberedFill.videoRatio)) {
                cancelAutoZoom();
                setRememberedFill(null);
                return false;
            }
            if (!ratiosMatch(ratios.screenRatio, rememberedFill.screenRatio)) return false;
            level = getFillLevels(ratios).find((candidate) => candidate.id === rememberedFill.level);
            if (!level) {
                cancelAutoZoom();
                setRememberedFill(null);
                return false;
            }
        } else {
            cancelAutoZoom();
            return false;
        }

        if (!level) return false;
        cancelAutoZoom();
        applyZoom(ZOOM_FILL, level.id, false);
        return true;
    }

    // Brings the zoom in line with the current layout without animation, and applies the pending automatic zoom as soon as it becomes available.
    // A video aspect ratio change resets any active Fill Screen zoom and clears the remembered level if its video ratio no longer matches.
    // A screen aspect ratio change (e.g., a screen rotation) resets any active Fill Screen zoom without clearing the remembered level, and waits to restore it if the screen returns to its original aspect ratio.
    function refreshZoom() {
        if (!fullscreenEl) return;
        const video = findVideo(fullscreenEl);
        const ratios = video && getRatios(video);

        if (ratios) {
            const videoChanged = lastVideoRatio !== null && !ratiosMatch(ratios.videoRatio, lastVideoRatio);
            lastVideoRatio = ratios.videoRatio;

            if (videoChanged) {
                clearFreeformReturnState();
                if (settings.fillMode === 'remember' && rememberedFill && !ratiosMatch(ratios.videoRatio, rememberedFill.videoRatio)) {
                    cancelAutoZoom();
                    setRememberedFill(null);
                }
                if (zoomMode === ZOOM_FILL) applyZoom(ZOOM_NONE, null, false);
                if (settings.fillMode === 'auto') {
                    armAutoZoom();
                    applyAutoZoom(video);
                }
                return;
            }

            if (zoomMode === ZOOM_FILL && appliedScreenRatio !== null && !ratiosMatch(ratios.screenRatio, appliedScreenRatio)) {
                applyZoom(ZOOM_NONE, null, false);
                if (settings.fillMode === 'remember' && rememberedFill) {
                    armAutoZoom();
                } else if (settings.fillMode === 'auto') {
                    armAutoZoom();
                    applyAutoZoom(video);
                }
                return;
            }
        }

        if (autoZoomPending && zoomMode === ZOOM_NONE) {
            if (video && applyAutoZoom(video)) return;
        }
        if (zoomMode !== ZOOM_NONE) {
            applyZoom(zoomMode, fillLevel, false);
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

    // Forces viewport-fit=cover for as long as Center all videos is enabled on the site. Stopping it restores or removes the viewport meta tag.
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

    // ---- Feature: ghost event guard --------------------------------------

    // Holds the time, as a performance.now() value, until which ghost events from a multi-finger gesture are swallowed.
    // Every multi-finger event pushes it forward, so it expires on its own even if the end of a gesture is never reported.
    let ghostGuardUntil = 0;

    // Extends the time during which ghost events are swallowed.
    function armGhostGuard() {
        ghostGuardUntil = performance.now() + GESTURE_SUPPRESS_MS;
    }

    // Swallows the context menus and clicks that the browser synthesizes from touch gestures that the extension owns.
    // A pinch or two-finger hold hides its touch events from the page, which also hides the finger movement from the browser's own gesture detection.
    // The browser then reports a long press 500 ms in, or a tap when the fingers lift, and players such as YouTube's desktop player answer with their own menu or a play/pause.
    // Context menus are also swallowed while a long press on a fullscreen button is pending or has just triggered.
    function onGhostEvent(event) {
        if (!event.isTrusted || isInsideControls(event.target)) return;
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

    // ---- Feature: touchscreen gestures -----------------------------------

    // Holds the smallest distance between the two fingers since the current pinch started or last stepped.
    let pinchMinDistance = null;

    // Holds the largest distance between the two fingers since the current pinch started or last stepped.
    let pinchMaxDistance = null;

    // Tells whether the current pinch has already stepped the zoom, or the current two-finger hold has already entered Freeform Zoom, so that each gesture zooms only once.
    let gestureDone = false;

    // Holds the timer that recognizes a two-finger press-and-hold gesture.
    let twoFingerHoldTimer = null;

    // Maps each tracked touch identifier to its starting { x, y } coordinates during a two-finger hold.
    let twoFingerHoldStarts = null;

    // Holds the previous two-finger distance and midpoint as { dist, midX, midY } while two fingers zoom and pan in Freeform Zoom.
    let freeformPinchPrev = null;

    // Holds the identifiers of the touch pointers that are currently down.
    const touchPointers = new Set();

    // Tells whether a multi-finger touch gesture is in progress, so that the page must not see the rest of its touch events.
    let hidingTouches = false;

    // Tells whether a multi-finger pointer gesture is in progress, so that the page must not see the rest of its pointer events.
    let hidingPointers = false;

    // Holds the first touch that the page saw start, as its target and Touch object, so that it can be cancelled if a second finger lands.
    let firstTouch = null;

    // Holds the first touch pointer that the page saw start, as its target, pointer identifier, and starting coordinates, so that it can be abandoned if a second finger lands.
    let firstPointer = null;

    // Cancels the default behavior of a touch event and hides it from the page.
    function blockTouchEvent(event) {
        if (event.cancelable) event.preventDefault();
        event.stopImmediatePropagation();
    }

    // Returns the horizontal position to which an abandoned finger is reported to move, which is PAGE_TOUCH_ABANDON_DISTANCE to the right, or to the left where the right would leave the window.
    function getAbandonedX(x) {
        return x + PAGE_TOUCH_ABANDON_DISTANCE <= window.innerWidth
        ? x + PAGE_TOUCH_ABANDON_DISTANCE
        : x - PAGE_TOUCH_ABANDON_DISTANCE;
    }

    // Makes the page abandon a touch pointer that it saw start and will never see end.
    // A pointercancel at the original position comes first, so that players that honor it abort immediately without any movement.
    // A pointermove follows, so that players that ignore pointercancel still clear any pending long-press timer.
    function abandonPagePointer(target, pointerId, x, y) {
        if (!target || !target.isConnected) return;
        const init = { pointerId, pointerType: 'touch', isPrimary: true, bubbles: true, composed: true };
        target.dispatchEvent(new PointerEvent('pointercancel', { ...init, clientX: x, clientY: y }));
        target.dispatchEvent(new PointerEvent('pointermove', { ...init, clientX: getAbandonedX(x), clientY: y }));
    }

    // Makes the page abandon a touch that it saw start and will never see end, in the same way as abandonPagePointer does for pointer events.
    // A touchcancel at the original position comes first, so that players that honor it abort before seeing any movement rather than reading a swipe.
    // A touchmove and a touchend follow, so that players that ignore touchcancel clear their long-press timer and active touch state without reading a tap.
    function abandonPageTouch(target, touch) {
        if (!target || !target.isConnected || !touch) return;
        const { identifier, clientX: x, clientY: y } = touch;
        try {
            const moved = new Touch({ identifier, target, clientX: getAbandonedX(x), clientY: y });
            const init = { bubbles: true, cancelable: true, composed: true, view: window };
            target.dispatchEvent(new TouchEvent('touchcancel', { ...init, touches: [], targetTouches: [], changedTouches: [touch] }));
            target.dispatchEvent(new TouchEvent('touchmove', { ...init, touches: [moved], targetTouches: [moved], changedTouches: [moved] }));
            target.dispatchEvent(new TouchEvent('touchend', { ...init, touches: [], targetTouches: [], changedTouches: [moved] }));
        } catch (error) {
            // Leaves the page alone on browsers that cannot construct touch events.
        }
    }

    // Abandons the first finger that the page saw touch down, once a second finger lands.
    // The page never sees the rest of the gesture, so without this it would keep waiting for that finger, and a press-and-hold gesture of the page would never end.
    function cancelPageTouch() {
        const pointer = firstPointer;
        const touch = firstTouch;
        firstPointer = null;
        firstTouch = null;
        if (pointer) abandonPagePointer(pointer.target, pointer.pointerId, pointer.x, pointer.y);
        if (touch) abandonPageTouch(touch.target, touch.touch);
    }

    // Returns the distance and the midpoint of the first two touches.
    function getPinchState(touches) {
        return {
            dist: touchDistance(touches[0], touches[1]),
            midX: (touches[0].clientX + touches[1].clientX) / 2,
            midY: (touches[0].clientY + touches[1].clientY) / 2,
        };
    }

    // Cancels a pending two-finger hold.
    function cancelTwoFingerHold() {
        clearTimeout(twoFingerHoldTimer);
        twoFingerHoldTimer = null;
        twoFingerHoldStarts = null;
    }

    // Starts the two-finger hold, which enters Freeform Zoom once two fingers have rested for LONG_PRESS_MS. Inside Freeform Zoom, two fingers zoom and pan instead.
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
            gestureDone = true;

            // Lets the fingers that are still down continue straight into a Freeform Zoom pinch, measured from their next movement.
            freeformPinchPrev = null;
            vibrate(LONG_PRESS_VIBRATION_MS);
            setZoom(ZOOM_FREEFORM);
        }, LONG_PRESS_MS);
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

    // Zooms and pans Freeform Zoom with two fingers. The point of the video under the midpoint of the fingers stays under it, so the video follows the fingers.
    // Right after a two-finger hold enters Freeform Zoom (gestureDone is true), movement stays ignored until the fingers pinch or drag past TWO_FINGER_HOLD_MOVE_TOLERANCE, so that finger tremor does not cut the zoom animation short.
    function pinchFreeform(touches) {
        const next = getPinchState(touches);
        const previous = freeformPinchPrev;
        if (!previous || previous.dist <= 0 || next.dist <= 0) {
            freeformPinchPrev = next;
            return;
        }

        if (gestureDone) {
            const distDelta = Math.abs(next.dist - previous.dist);
            const midDelta = Math.hypot(next.midX - previous.midX, next.midY - previous.midY);
            if (distDelta < TWO_FINGER_HOLD_MOVE_TOLERANCE && midDelta < TWO_FINGER_HOLD_MOVE_TOLERANCE) return;
            gestureDone = false;
            freeformPinchPrev = next;
            return;
        }

        freeformPinchPrev = next;

        const video = fullscreenEl && findVideo(fullscreenEl);
        const geom = video && getFreeformGeometry(video, freeformScale);
        if (!geom) return;

        const nextScale = clampValue(freeformScale * (next.dist / previous.dist), FREEFORM_MIN_ZOOM, FREEFORM_MAX_ZOOM);
        const ratio = nextScale / freeformScale;
        const centerX = window.innerWidth / 2;
        const centerY = window.innerHeight / 2;
        const pan = getFreeformPan(geom);
        const nextX = next.midX - centerX - ratio * (previous.midX - centerX - pan.x);
        const nextY = next.midY - centerY - ratio * (previous.midY - centerY - pan.y);
        applyFreeformTransform(nextScale, nextX, nextY);
    }

    // Steps the Fill Screen zoom on a pinch: the first step uses PINCH_THRESHOLD, and any further steps in the same continuous pinch use PINCH_REPEAT_THRESHOLD.
    function pinchFillScreen(touches) {
        if (twoFingerHoldTimer && hasTwoFingerHoldDrifted(touches)) cancelTwoFingerHold();
        if (pinchMinDistance === null) return;

        const distance = touchDistance(touches[0], touches[1]);
        pinchMinDistance = Math.min(pinchMinDistance, distance);
        pinchMaxDistance = Math.max(pinchMaxDistance, distance);

        const threshold = gestureDone ? PINCH_REPEAT_THRESHOLD : PINCH_THRESHOLD;
        const outward = distance - pinchMinDistance;
        const inward = pinchMaxDistance - distance;
        if (outward <= threshold && inward <= threshold) return;

        cancelTwoFingerHold();
        if (outward > threshold ? zoomIn() : zoomOut()) {
            gestureDone = true;
            pinchMinDistance = distance;
            pinchMaxDistance = distance;
        } else if (outward > threshold) {
            pinchMinDistance = distance;
        } else {
            pinchMaxDistance = distance;
        }
    }

    // Tracks touch starts for pinches, two-finger holds, and multi-finger gesture blocking.
    // The first finger is remembered so that cancelPageTouch can cancel it if a second finger lands, and every multi-finger event is hidden from the page.
    function onTouchStart(event) {
        if (!event.isTrusted) return;

        if (event.touches.length === 1) {
            hidingTouches = false;
            firstTouch = { target: event.target, touch: event.changedTouches[0] };
            pinchMinDistance = null;
            pinchMaxDistance = null;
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
            freeformPinchPrev = getPinchState(event.touches);
            pinchMinDistance = freeformPinchPrev.dist;
            pinchMaxDistance = freeformPinchPrev.dist;
            gestureDone = false;
            startTwoFingerHold(event.touches);
        } else {
            pinchMinDistance = null;
            pinchMaxDistance = null;
            freeformPinchPrev = null;
            cancelTwoFingerHold();
        }
    }

    // Steps the Fill Screen zoom, or zooms and pans continuously in Freeform Zoom, while two fingers move.
    // Leftover single-finger movement after a pinch stays hidden until every finger lifts, so that it is not read as a swipe.
    function onTouchMove(event) {
        if (!event.isTrusted) return;
        if (event.touches.length >= 2) hidingTouches = true;
        if (!hidingTouches) return;

        armGhostGuard();
        blockTouchEvent(event);
        if (event.touches.length !== 2) return;

        if (zoomMode === ZOOM_FREEFORM) {
            pinchFreeform(event.touches);
        } else {
            pinchFillScreen(event.touches);
        }
    }

    // Ends the current pinch when fewer than two fingers remain, and keeps hiding touch endings from the page until the last finger lifts.
    function onTouchEnd(event) {
        if (!event.isTrusted) return;
        if (event.touches.length < 2) {
            pinchMinDistance = null;
            pinchMaxDistance = null;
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

    // Tracks a touch pointer, remembers the first pointer for cancellation, and hides multi-finger pointer events from the page.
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

    // Listens for pinches and two-finger holds on the fullscreen element, blocks competing multi-finger gestures of the page, and disables the browser's own touch handling there.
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
            pinchMinDistance = null;
            pinchMaxDistance = null;
            gestureDone = false;
            freeformPinchPrev = null;
            hidingTouches = false;
            hidingPointers = false;
            firstTouch = null;
            firstPointer = null;
        });
    }

    // ---- Feature: Freeform Zoom mouse panning ----------------------------

    // Pans Freeform Zoom with a left-click drag anywhere on the fullscreen player, except on the extension's own controls and on fullscreen buttons.
    // A drag starts only after FREEFORM_DRAG_THRESHOLD pixels of movement, so that plain clicks still reach the player, and the click that ends a drag is suppressed.
    function startFreeformPan(signal) {
        let dragPointerId = null;
        let dragStartX = 0;
        let dragStartY = 0;
        let dragStartPan = null;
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
            if (dragPointerId !== null || isInsideControls(event.target) || findFullscreenButton(event)) return;

            const video = fullscreenEl && findVideo(fullscreenEl);
            const geom = video && getFreeformGeometry(video, freeformScale);
            if (!geom) return;

            clearSuppressDragClick();
            dragPointerId = event.pointerId;
            dragStartX = event.clientX;
            dragStartY = event.clientY;
            dragStartPan = getFreeformPan(geom);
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
            applyFreeformTransform(freeformScale, dragStartPan.x + deltaX, dragStartPan.y + deltaY);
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
            suppressDragClickTimer = setTimeout(clearSuppressDragClick, FREEFORM_DRAG_CLICK_SUPPRESS_MS);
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

    // Holds the timer that recognizes a long press on a fullscreen button.
    let longPressTimer = null;

    // Holds the pointer identifier, pointer type, target, and starting coordinates of a pending long press, or null when none is active.
    let longPressState = null;

    // Tells whether a long press just triggered, so that the ensuing release and click events are suppressed.
    let suppressLongPressRelease = false;

    // Holds the fallback timer that clears suppressLongPressRelease if no click follows a long press.
    let suppressReleaseTimer = null;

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

    // Starts the long-press timer when a primary pointer presses a fullscreen button. A second pointer cancels a pending long press instead.
    // A completed long press runs the zoom action that the long-press setting selects.
    function onLongPressPointerDown(event) {
        if (!event.isTrusted) return;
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
            vibrate(LONG_PRESS_VIBRATION_MS);
            const action = LONG_PRESS_ACTIONS.get(settings.longPressAction);
            if (action) action();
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

    // Ends a long press when the tracked pointer lifts or is cancelled, and suppresses the release if the long press already triggered.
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

    // Keeps the touchend and mouseup of a triggered long press from reaching the fullscreen button.
    function onLongPressReleaseEvent(event) {
        if (!event.isTrusted || !suppressLongPressRelease) return;
        if (event.cancelable) event.preventDefault();
        event.stopPropagation();
    }

    // Suppresses the click that follows a triggered long press, so that the player does not leave fullscreen.
    function onLongPressClick(event) {
        if (!suppressLongPressRelease) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        clearSuppressRelease();
    }

    // Listens for long presses on the fullscreen buttons of any player.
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

    // ---- Feature: on-screen buttons --------------------------------------

    // Stores the shared no-selection and no-callout rules of all on-screen controls.
    const CONTROL_USER_SELECT_STYLE = `
    user-select: none; -webkit-user-select: none;
    -webkit-touch-callout: none; -webkit-tap-highlight-color: transparent;
    `;

    // Stores the shared surface of every on-screen button and of the Freeform Zoom slider.
    const CONTROL_SURFACE_STYLE = `
    box-sizing: border-box; margin: 0; min-height: 0; max-height: none;
    background: rgba(28,28,28,0.8); border-radius: 28px;
    opacity: ${CONTROL_IDLE_OPACITY}; transition: opacity ${CONTROL_FADE_MS}ms;
    pointer-events: auto; backdrop-filter: blur(4px);
    ${CONTROL_USER_SELECT_STYLE}
    `;

    // Stores the inline style of every on-screen button.
    const BUTTON_STYLE = `
    ${CONTROL_SURFACE_STYLE}
    color: #fff; border: 0px; padding: 8px 14px;
    cursor: pointer; font-size: 14px; font-weight: 500; font-family: sans-serif;
    display: flex; align-items: center; gap: 6px; white-space: nowrap;
    touch-action: manipulation;
    `;

    // Stores the inline style of the container that holds the on-screen controls.
    // The top edge is fixed, so the first control never moves when the number of controls changes.
    // It sits where the two-button layout used to start when the container was centered with translateY(-25%): two 36-pixel buttons and a 10-pixel gap make 82 pixels, a quarter of which is 20.5 pixels.
    const BUTTON_CONTAINER_STYLE = `
    position: fixed; right: 12px; top: calc(25% - 40px);
    z-index: 2147483647; display: flex; flex-direction: column; gap: 10px;
    pointer-events: none;
    opacity: 0; visibility: hidden;
    transition: opacity ${CONTROL_FADE_MS}ms ease, visibility ${CONTROL_FADE_MS}ms;
    ${CONTROL_USER_SELECT_STYLE}
    `;

    // Store the inline styles of the vertical Freeform Zoom slider.
    const SLIDER_WRAPPER_STYLE = `
    ${CONTROL_SURFACE_STYLE}
    border: 0; padding: 14px 0; width: 40px; height: min(160px, 50vh);
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    align-self: flex-end; cursor: pointer; touch-action: none;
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

    // Returns the markup of a Tabler outline icon with the given name and path data.
    function createIconMarkup(name, paths) {
        const pathMarkup = paths.map((d) => `<path d="${d}"/>`).join('');
        return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="icon icon-tabler icons-tabler-outline icon-tabler-${name}" style="width: 20px; height: 20px; flex-shrink: 0; pointer-events: none;"><path stroke="none" d="M0 0h24v24H0z" fill="none"/>${pathMarkup}</svg>`;
    }

    // Stores the icons of the Fill Screen and Zoom In buttons, the Reset and Exit buttons, and the Freeform Zoom button.
    const ICON_FILL = createIconMarkup('arrows-maximize', ['M16 4l4 0l0 4', 'M14 10l6 -6', 'M8 20l-4 0l0 -4', 'M4 20l6 -6', 'M16 20l4 0l0 -4', 'M14 14l6 6', 'M8 4l-4 0l0 4', 'M4 4l6 6']);
    const ICON_RESET = createIconMarkup('arrows-minimize', ['M5 9l4 0l0 -4', 'M3 3l6 6', 'M5 15l4 0l0 4', 'M3 21l6 -6', 'M19 9l-4 0l0 -4', 'M15 9l6 -6', 'M19 15l-4 0l0 4', 'M15 15l6 6']);
    const ICON_FREEFORM = createIconMarkup('zoom', ['M3 10a7 7 0 1 0 14 0a7 7 0 1 0 -14 0', 'M21 21l-6 -6']);

    // Maps each on-screen button to its label, its icon, and the zoom action that it performs.
    // Fill Screen starts the Fill Screen cycle, and Zoom In takes its place, at the same position, once a Fill Screen level is applied.
    // Exit is shown only in Freeform Zoom and returns to the zoom state active prior to entering Freeform Zoom.
    const BUTTONS = {
        'fill': { label: 'Fill Screen', icon: ICON_FILL, action: zoomIn },
        'zoom-in': { label: 'Zoom In', icon: ICON_FILL, action: zoomIn },
        'reset': { label: 'Reset', icon: ICON_RESET, action: resetZoom },
        'exit': { label: 'Exit', icon: ICON_RESET, action: exitFreeformZoom },
        'freeform': { label: 'Freeform Zoom', icon: ICON_FREEFORM, action: toggleFreeformZoom },
    };

    // Names the Freeform Zoom slider in the list of on-screen controls.
    const SLIDER_CONTROL = 'slider';

    // Holds the container of the on-screen controls, or null while the controls are not shown.
    let buttonContainer = null;

    // Holds the elements of the Freeform Zoom slider as { wrapper, fill, thumb }, or null while it is not shown.
    let slider = null;

    // Tells whether the Freeform Zoom slider is being dragged.
    let sliderDragging = false;

    // Holds the timer that hides the on-screen controls after a period without interaction, and the time of the last interaction that revealed them.
    let hideTimer = null;
    let lastActivityTime = 0;

    // Holds the timer for sequential Freeform Zoom control swaps, and removal timers for fading-out trailing controls.
    let controlsSwapTimer = null;
    const exitTimers = new Map();

    // Track the visibility of the on-screen controls and active touch/keyboard state.
    let buttonsVisible = false;
    let unhideTapPending = false;
    let lastInputWasTouch = false;
    let activeUiTouches = 0;
    const activeUiKeys = new Set();

    // Tells whether a node belongs to the extension's on-screen controls.
    function isInsideControls(node) {
        return Boolean(buttonContainer) && node instanceof Node && buttonContainer.contains(node);
    }

    // Tells whether any keyboard key (including the extension's shortcut) is currently held down.
    function isUiKeyDown() {
        return activeUiKeys.size > 0 || shortcutHeld;
    }

    // Enables or disables pointer events on every non-exiting control in the container.
    function setControlsInteractive(interactive, container = buttonContainer) {
        if (!container) return;
        for (const child of container.children) {
            child.style.pointerEvents = interactive && !child.dataset.exiting ? 'auto' : 'none';
        }
    }

    // Records an interaction and makes sure that a timer is running that will hide the controls later.
    function markActivity() {
        lastActivityTime = performance.now();
        if (!hideTimer) hideTimer = setTimeout(onHideTimer, BUTTON_HIDE_DELAY_MS);
    }

    // Hides the controls once the interaction delay has passed, unless hovered/focused by mouse or keyboard, dragging the slider, touching the screen, or holding a key.
    function onHideTimer() {
        hideTimer = null;
        if (!buttonContainer) return;
        const remaining = BUTTON_HIDE_DELAY_MS - (performance.now() - lastActivityTime);
        if (remaining > 0) {
            hideTimer = setTimeout(onHideTimer, remaining);
            return;
        }
        const isHoveredOrFocused = !lastInputWasTouch && buttonContainer.matches(':hover, :focus-within');
        if (isHoveredOrFocused || sliderDragging || activeUiTouches > 0 || isUiKeyDown()) return;
        buttonsVisible = false;
        setControlsInteractive(false);
        buttonContainer.style.opacity = '0';
        buttonContainer.style.visibility = 'hidden';
    }

    // Reveals the controls and restarts the countdown that hides them.
    function showButtons() {
        if (!buttonContainer) return;
        buttonsVisible = true;
        setControlsInteractive(true);
        buttonContainer.style.opacity = '1';
        buttonContainer.style.visibility = 'visible';
        markActivity();
    }

    // Highlights a control while hovered or focused with mouse/keyboard, and dims it afterwards when canDim allows it.
    function addHighlightListeners(control, canDim) {
        const highlight = () => {
            if (unhideTapPending || lastInputWasTouch || control.dataset.exiting) return;
            control.style.opacity = CONTROL_ACTIVE_OPACITY;
            showButtons();
        };
        const dim = () => {
            if (control.dataset.exiting) return;
            if (canDim()) control.style.opacity = CONTROL_IDLE_OPACITY;
            markActivity();
        };
        for (const type of ['mouseenter', 'focus']) control.addEventListener(type, highlight);
        for (const type of ['mouseleave', 'blur']) control.addEventListener(type, dim);
    }

    // Updates the fill, the thumb, and the accessible value of the Freeform Zoom slider, which maps the scale logarithmically onto its height.
    function updateFreeformSlider() {
        if (!slider) return;
        const logScale = Math.log(freeformScale / FREEFORM_MIN_ZOOM);
        const logRange = Math.log(FREEFORM_MAX_ZOOM / FREEFORM_MIN_ZOOM);
        const ratio = clampValue(logScale / logRange, 0, 1);
        const percent = `${ratio * 100}%`;
        slider.fill.style.height = percent;
        slider.thumb.style.bottom = percent;
        slider.wrapper.setAttribute('aria-valuenow', freeformScale.toFixed(2));
    }

    // Creates the vertical Freeform Zoom slider that is shown below the Exit button in Freeform Zoom.
    // Dragging it changes the scale while keeping the pan, and its events never reach the page.
    function createFreeformSlider() {
        const wrapper = document.createElement('div');
        wrapper.dataset.key = SLIDER_CONTROL;
        wrapper.style.cssText = SLIDER_WRAPPER_STYLE;
        wrapper.setAttribute('role', 'slider');
        wrapper.setAttribute('aria-label', 'Freeform Zoom level');
        wrapper.setAttribute('aria-valuemin', String(FREEFORM_MIN_ZOOM));
        wrapper.setAttribute('aria-valuemax', String(FREEFORM_MAX_ZOOM));
        wrapper.tabIndex = 0;

        const track = document.createElement('div');
        track.style.cssText = SLIDER_TRACK_STYLE;
        const fill = document.createElement('div');
        fill.style.cssText = SLIDER_FILL_STYLE;
        const thumb = document.createElement('div');
        thumb.style.cssText = SLIDER_THUMB_STYLE;
        track.append(fill, thumb);
        wrapper.appendChild(track);

        slider = { wrapper, fill, thumb };
        updateFreeformSlider();

        // Sets the scale from a vertical pointer position on the track.
        function applyClientY(clientY) {
            const rect = track.getBoundingClientRect();
            if (!rect.height) return;
            const ratio = clampValue((rect.bottom - clientY) / rect.height, 0, 1);
            const nextScale = FREEFORM_MIN_ZOOM * Math.pow(FREEFORM_MAX_ZOOM / FREEFORM_MIN_ZOOM, ratio);
            const video = fullscreenEl && findVideo(fullscreenEl);
            const geom = video && getFreeformGeometry(video, freeformScale);
            const pan = geom ? getFreeformPan(geom) : { x: 0, y: 0 };
            applyFreeformTransform(nextScale, pan.x, pan.y);
        }

        addHighlightListeners(wrapper, () => !sliderDragging);

        wrapper.addEventListener('pointerdown', (event) => {
            if (!event.isTrusted || (event.pointerType === 'mouse' && event.button !== 0)) return;
            if (unhideTapPending) return;
            event.preventDefault();
            event.stopPropagation();
            wrapper.setPointerCapture(event.pointerId);
            sliderDragging = true;
            wrapper.style.opacity = CONTROL_ACTIVE_OPACITY;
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
            const isHoveredOrFocused = !lastInputWasTouch && wrapper.matches(':hover, :focus-within');
            if (!isHoveredOrFocused) wrapper.style.opacity = CONTROL_IDLE_OPACITY;
            markActivity();
        };
        wrapper.addEventListener('pointerup', endSliderDrag);
        wrapper.addEventListener('pointercancel', endSliderDrag);

        return wrapper;
    }

    // Updates an on-screen button's icon, label, and key in-place without recreating the element or triggering a fade.
    function updateButton(button, key) {
        const { label, icon } = BUTTONS[key];
        button.dataset.key = key;
        button.innerHTML = icon;
        const text = document.createElement('span');
        text.textContent = label;
        text.style.cssText = 'pointer-events: none; user-select: none; -webkit-user-select: none;';
        button.appendChild(text);
    }

    // Creates an on-screen button that performs its zoom action without letting the page see the click.
    // Touch/pen taps activate directly on pointerup so browsers that suppress synthetic clicks on touchscreens still register every tap.
    function createButton(key) {
        const button = document.createElement('button');
        button.style.cssText = BUTTON_STYLE;
        updateButton(button, key);
        addHighlightListeners(button, () => true);

        let tapPointerId = null;
        let lastTouchTapTime = 0;

        button.addEventListener('pointerdown', (event) => {
            if (!event.isTrusted) return;
            if (isTouchPointer(event)) {
                tapPointerId = event.pointerId;
            } else {
                tapPointerId = null;
                lastTouchTapTime = 0;
            }
        });

        button.addEventListener('pointerup', (event) => {
            if (!event.isTrusted || event.pointerId !== tapPointerId) return;
            tapPointerId = null;
            if (button.dataset.exiting) return;
            const rect = button.getBoundingClientRect();
            if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) return;
            lastTouchTapTime = performance.now();
            armGhostGuard();
            button.blur();
            showButtons();
            BUTTONS[button.dataset.key].action();
        });

        button.addEventListener('pointercancel', (event) => {
            if (event.pointerId === tapPointerId) tapPointerId = null;
        });

        button.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            if (performance.now() - lastTouchTapTime < 400) return;
            if (unhideTapPending) {
                unhideTapPending = false;
                return;
            }
            if (lastInputWasTouch) button.blur();
            showButtons();
            BUTTONS[button.dataset.key].action();
        });
        return button;
    }

    // Cancels all pending fade-out removal timers.
    function clearExitTimers() {
        for (const timer of exitTimers.values()) clearTimeout(timer);
        exitTimers.clear();
    }

    // Replaces all controls in the container with a fresh set for the given keys, optionally fading them in.
    function mountControls(keys, animate) {
        clearExitTimers();
        slider = null;
        sliderDragging = false;
        const elements = keys.map((key) => (key === SLIDER_CONTROL ? createFreeformSlider() : createButton(key)));
        if (animate) {
            for (const el of elements) el.style.opacity = '0';
        }
        buttonContainer.replaceChildren(...elements);
        if (animate && elements.length) {
            void buttonContainer.offsetWidth;
            for (const el of elements) el.style.opacity = CONTROL_IDLE_OPACITY;
        }
        setControlsInteractive(buttonsVisible);
    }

    // Fades out all current controls before mounting a fresh set for Freeform Zoom transitions.
    function swapControls(keys) {
        clearExitTimers();
        slider = null;
        sliderDragging = false;
        for (const child of buttonContainer.children) {
            child.dataset.exiting = 'true';
            child.style.pointerEvents = 'none';
            child.style.opacity = '0';
        }
        controlsSwapTimer = setTimeout(() => {
            controlsSwapTimer = null;
            if (buttonContainer) mountControls(keys, true);
        }, CONTROL_FADE_MS);
    }

    // Returns the on-screen controls that fit the current state, from top to bottom.
    // Without zoom, Fill Screen (when a Fill Screen level is available) sits above Freeform Zoom.
    // In Fill Screen mode, Zoom In takes the place of Fill Screen while another level is available, with Freeform Zoom in the middle and Reset below it.
    // On the last Fill Screen level, Reset moves to the top position in place of Zoom In, so that repeated clicks at that position end with a reset, like the keyboard shortcut.
    // In Freeform Zoom, Exit sits above the Freeform Zoom slider.
    function getControlKeys() {
        if (zoomMode === ZOOM_FREEFORM) return ['exit', SLIDER_CONTROL];
        const video = findVideo(fullscreenEl);
        if (!video) return zoomMode === ZOOM_NONE ? [] : ['reset'];
        const hasNext = Boolean(getNextFillLevel(video));
        if (zoomMode === ZOOM_FILL) return hasNext ? ['zoom-in', 'freeform', 'reset'] : ['reset', 'freeform'];
        return hasNext ? ['fill', 'freeform'] : ['freeform'];
    }

    // Shows the controls that fit the current state.
    // Switching into or out of Freeform Zoom fades out all current controls completely before fading in the new set.
    // Within Fill Screen mode, existing button slots update in-place without fading, while added or removed trailing slots fade in or out in normal flow.
    function updateButtons() {
        if (!buttonContainer) return;
        const keys = getControlKeys();
        const signature = keys.join();
        if (buttonContainer.dataset.controls === signature) {
            updateFreeformSlider();
            return;
        }
        const isInitial = !('controls' in buttonContainer.dataset);
        const wasFreeform = buttonContainer.dataset.freeform === 'true';
        const isFreeform = keys.includes(SLIDER_CONTROL);
        buttonContainer.dataset.controls = signature;
        buttonContainer.dataset.freeform = String(isFreeform);

        if (isInitial) {
            mountControls(keys, false);
            return;
        }

        if (controlsSwapTimer) {
            clearTimeout(controlsSwapTimer);
            controlsSwapTimer = null;
            mountControls(keys, true);
            return;
        }

        if (isFreeform !== wasFreeform) {
            swapControls(keys);
            return;
        }

        const existing = [...buttonContainer.children];

        for (let i = 0; i < keys.length; i++) {
            const key = keys[i];
            const current = existing[i];
            if (!current) {
                const el = createButton(key);
                el.style.opacity = '0';
                buttonContainer.appendChild(el);
                void el.offsetWidth;
                el.style.opacity = CONTROL_IDLE_OPACITY;
            } else {
                const exitTimer = exitTimers.get(current);
                if (exitTimer) {
                    clearTimeout(exitTimer);
                    exitTimers.delete(current);
                    delete current.dataset.exiting;
                    current.style.opacity = CONTROL_IDLE_OPACITY;
                }
                if (current.dataset.key !== key) updateButton(current, key);
            }
        }

        for (let i = keys.length; i < existing.length; i++) {
            const el = existing[i];
            if (exitTimers.has(el)) continue;
            el.dataset.exiting = 'true';
            el.style.pointerEvents = 'none';
            el.style.opacity = '0';
            exitTimers.set(el, setTimeout(() => {
                exitTimers.delete(el);
                el.remove();
            }, CONTROL_FADE_MS));
        }

        setControlsInteractive(buttonsVisible);
    }

    // Tells whether a pointer event comes from a finger or a pen rather than from a mouse.
    function isTouchPointer(event) {
        return event.pointerType === 'touch' || event.pointerType === 'pen';
    }

    // Adds the on-screen controls to the fullscreen element and reveals them on any interaction. Stopping it removes them again.
    function startButtons(signal) {
        buttonContainer = document.createElement('div');
        buttonContainer.style.cssText = BUTTON_CONTAINER_STYLE;
        fullscreenEl.appendChild(buttonContainer);

        // Swallows every activation and highlight event of a tap that only reveals hidden controls.
        for (const type of ['pointerdown', 'touchstart', 'mousedown', 'mouseup', 'click']) {
            listenCapture(buttonContainer, type, (event) => {
                if (!unhideTapPending) return;
                event.preventDefault();
                event.stopImmediatePropagation();
                if (event.type === 'click') unhideTapPending = false;
            }, signal, false);
        }

        // Keeps tap events on the controls from bubbling to the player and waking up its UI.
        for (const type of ['pointerdown', 'pointerup', 'touchstart', 'touchend', 'mousedown', 'mouseup', 'click']) {
            buttonContainer.addEventListener(type, (event) => event.stopPropagation(), { signal });
        }

        // Prevents text selection, context menus, and dragging on all on-screen controls.
        for (const type of ['selectstart', 'contextmenu', 'dragstart']) {
            buttonContainer.addEventListener(type, (event) => event.preventDefault(), { signal });
        }

        // Records input type and arms a reveal-only tap whenever a primary touch lands while controls are hidden.
        listenCapture(document, 'pointerdown', (event) => {
            if (!event.isTrusted) return;
            lastInputWasTouch = isTouchPointer(event);
            unhideTapPending = lastInputWasTouch && !buttonsVisible;
            showButtons();
        }, signal);

        // Tracks active fingers on screen so controls stay visible while touching the screen.
        listenCapture(document, 'touchstart', (event) => {
            if (event.isTrusted) activeUiTouches = event.touches.length;
        }, signal);

        for (const type of ['touchend', 'touchcancel']) {
            listenCapture(document, type, (event) => {
                if (!event.isTrusted) return;
                activeUiTouches = event.touches.length;
                if (buttonsVisible && activeUiTouches === 0) markActivity();
            }, signal);
        }

        // Reveals the controls on mouse movement, ignoring touch-emulated movement.
        listenCapture(document, 'pointermove', (event) => {
            if (!event.isTrusted || isTouchPointer(event)) return;
            lastInputWasTouch = false;
            showButtons();
        }, signal);

        // Keeps controls visible while any keyboard key is held down, and restarts the auto-hide countdown once released.
        listenCapture(document, 'keydown', (event) => {
            if (!event.isTrusted) return;
            lastInputWasTouch = false;
            unhideTapPending = false;
            if (event.code) activeUiKeys.add(event.code);
            showButtons();
        }, signal);

        listenCapture(document, 'keyup', (event) => {
            if (!event.isTrusted) return;
            if (event.code) activeUiKeys.delete(event.code);
            if (buttonsVisible && !isUiKeyDown()) markActivity();
        }, signal);

        // Clears held touch/key state if the window loses focus so the controls never remain stuck visible.
        window.addEventListener('blur', () => {
            activeUiTouches = 0;
            activeUiKeys.clear();
            if (buttonsVisible) markActivity();
        }, { signal });

        // Ends a reveal-only tap with its click, and keeps that click away from the controls.
        listenCapture(document, 'click', (event) => {
            if (!event.isTrusted || !unhideTapPending) return;
            if (isInsideControls(event.target)) {
                event.preventDefault();
                event.stopImmediatePropagation();
            }
            unhideTapPending = false;
        }, signal, false);

        updateButtons();
        void buttonContainer.offsetWidth;
        showButtons();

        onStop(signal, () => {
            clearTimeout(hideTimer);
            hideTimer = null;
            clearTimeout(controlsSwapTimer);
            controlsSwapTimer = null;
            clearExitTimers();
            slider = null;
            sliderDragging = false;
            buttonsVisible = false;
            unhideTapPending = false;
            lastInputWasTouch = false;
            activeUiTouches = 0;
            activeUiKeys.clear();
            const container = buttonContainer;
            buttonContainer = null;
            if (fullscreenEl && container.isConnected) {
                setControlsInteractive(false, container);
                container.style.opacity = '0';
                container.style.visibility = 'hidden';
                setTimeout(() => container.remove(), CONTROL_FADE_MS);
            } else {
                container.remove();
            }
        });
    }

    // ---- Keyboard shortcut -----------------------------------------------

    // The keyboard shortcut is recorded in the popup and handled here with ordinary key events, which report both the press and the release.
    // A tap cycles through the Fill Screen levels as soon as any key of the shortcut is released, and holding it for LONG_PRESS_MS toggles Freeform Zoom.
    // The listeners are registered at document_start, before any script of the page, so that they always run first. They act, and hide the shortcut from the page, only while a video is fullscreen in the currently focused window/frame.

    // Holds the timer that turns the current press of the shortcut into a long press, or null when no press is pending.
    let shortcutTimer = null;

    // Tells whether the shortcut is held, from its first key press until any key is released.
    let shortcutHeld = false;

    // Forgets the current press of the shortcut without performing any zoom action.
    function cancelShortcutPress() {
        clearTimeout(shortcutTimer);
        shortcutTimer = null;
        if (!shortcutHeld) return;
        shortcutHeld = false;
        if (buttonsVisible && !isUiKeyDown()) markActivity();
    }

    // Starts a press of the shortcut and hides it from the page. Automatic key repeats of a held shortcut are hidden as well but ignored.
    // A new key press always starts a new press, even if the release of the previous one was never seen.
    function onShortcutKeyDown(event) {
        if (!event.isTrusted || !fullscreenEl || !settings.shortcut || !document.hasFocus()) return;
        if (!isSameShortcut(getShortcutFromEvent(event), settings.shortcut)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.repeat) return;
        cancelShortcutPress();
        shortcutHeld = true;
        shortcutTimer = setTimeout(() => {
            shortcutTimer = null;
            if (!document.hasFocus()) return;
            toggleFreeformZoom();
        }, LONG_PRESS_MS);
    }

    // Ends a press of the shortcut when any key is released. A press that is released before its long press triggers is a tap.
    // The release of the main key is hidden from the page, like its press.
    function onShortcutKeyUp(event) {
        if (!event.isTrusted || !shortcutHeld) return;
        const isTap = Boolean(shortcutTimer);
        cancelShortcutPress();
        if (settings.shortcut && event.code === settings.shortcut.code) {
            event.preventDefault();
            event.stopImmediatePropagation();
        }
        if (isTap && document.hasFocus()) cycleFillScreen();
    }

    // ---- Fullscreen lifecycle --------------------------------------------

    // Starts working on a fullscreen element that contains a video. The automatic zoom of Auto Fill or Remember is applied instantly when it is available.
    function enterFullscreen(root) {
        fullscreenEl = root;
        zoomMode = ZOOM_NONE;
        fillLevel = null;
        appliedScreenRatio = null;
        lastVideoRatio = null;
        clearFreeformReturnState();
        armAutoZoom();
        syncFeatures();
        refreshZoom();
    }

    // Stops working on the fullscreen element, which restores everything that was modified on the page and forgets any pending press of the keyboard shortcut.
    function exitFullscreen() {
        if (!fullscreenEl) return;
        fullscreenEl = null;
        zoomMode = ZOOM_NONE;
        fillLevel = null;
        appliedScreenRatio = null;
        lastVideoRatio = null;
        cancelAutoZoom();
        cancelShortcutPress();
        resetFreeformState();
        clearFreeformReturnState();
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
    // A change of the fill mode while an unzoomed video is fullscreen starts waiting for the automatic zoom of the new mode.
    function applySettings(loadedSettings) {
        const previousFillMode = settings && settings.fillMode;
        settings = loadedSettings;
        const siteEnabled = isSiteEnabled();
        if (fullscreenEl && zoomMode === ZOOM_NONE && previousFillMode !== settings.fillMode) armAutoZoom();
        syncFeature(startViewport, siteEnabled && settings.centerVideos);
        syncFeature(startFullscreenListener, siteEnabled);
        syncFeatures();
        refreshZoom();

        // Tells the page world whether background play and auto-rotate are enabled on this site.
        backgroundPlayBridge.send(isBackgroundPlayEnabled(siteEnabled));
        autoRotateBridge.send(siteEnabled && settings.rotateVideos);
    }

    // ---- Boot ------------------------------------------------------------

    // Follows the remembered Fill Screen level, and reloads and reapplies every setting whenever any other stored value changes.
    // The remembered level changes on every Fill Screen zoom in Remember mode, and reapplying the settings would refresh the zoom and cut its animation short, so a change to it alone never reloads the settings.
    chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== 'local') return;
        if (REMEMBERED_FILL_STORAGE_KEY in changes) rememberedFill = toRememberedFill(changes[REMEMBERED_FILL_STORAGE_KEY].newValue);
        if (Object.keys(changes).some((key) => key !== REMEMBERED_FILL_STORAGE_KEY)) loadSettings(applySettings);
    });

    // Listens for the keyboard shortcut on the window in the capture phase, ahead of every listener of the page.
    // Losing window focus cancels a pending press, because its key release would go to another window.
    window.addEventListener('keydown', onShortcutKeyDown, true);
    window.addEventListener('keyup', onShortcutKeyUp, true);
    window.addEventListener('blur', cancelShortcutPress);

    // Loads the remembered Fill Screen level first, so that a video that is already fullscreen when the script starts can use it, and then loads and applies the stored settings.
    chrome.storage.local.get(REMEMBERED_FILL_STORAGE_KEY, (result) => {
        rememberedFill = toRememberedFill(result && result[REMEMBERED_FILL_STORAGE_KEY]);
        loadSettings(applySettings);
    });
})();
