// Fill Screen Anywhere: popup script.
// It relies on the constants and functions from defaults.js, which popup.html loads first.

// ---- Constants -------------------------------------------------------

// Returns the element with the given identifier.
const $ = (id) => document.getElementById(id);

// Names the class that popup.html styles for small screens.
const SMALL_SCREEN_CLASS = 'is-small';

// Describes every setting that is chosen with a segmented control: the button of each value, an optional element and text of the hint for each value, and an optional function that updates the rest of the popup for the selected value.
const SEGMENTED_SETTINGS = {
    mode: {
        buttons: { deny: 'modeDeny', allow: 'modeAllow' },
        hintId: 'listHint',
        hints: {
            deny: 'Runs on every website except these.',
            allow: 'Only runs on these websites.',
        },
        onSelect: (value) => {
            $('denyList').style.display = value === 'deny' ? '' : 'none';
            $('allowList').style.display = value === 'allow' ? '' : 'none';
        },
    },
    fillMode: {
        buttons: { manual: 'fillModeManual', auto: 'fillModeAuto', remember: 'fillModeRemember' },
        hintId: 'fillModeHint',
        hints: {
            manual: 'Fill the screen manually.',
            auto: 'Fill the screen automatically (only up to 1.2× zoom).',
            remember: 'Save and restore the last zoom level.',
        },
    },
    backgroundPlay: {
        buttons: { off: 'bgPlayOff', everywhere: 'bgPlayEverywhere', custom: 'bgPlayCustom' },
        hintId: 'backgroundPlayHint',
        hints: {
            off: 'Do not play videos in the background.',
            everywhere: 'Keep playing videos while using other apps.',
            custom: 'Keep playing videos while using other apps.\nOnly runs on these websites.',
        },
        onSelect: (value) => {
            $('backgroundPlayList').style.display = value === 'custom' ? '' : 'none';
        },
    },
    longPressAction: {
        buttons: { off: 'longPressOff', [ACTION_FILL_SCREEN]: 'longPressFill', [ACTION_FREEFORM_ZOOM]: 'longPressFreeform' },
    },
};

// Lists the settings that hold domain lists. Each key is also the identifier of its textarea.
const LIST_SETTINGS = ['denyList', 'allowList', 'backgroundPlayList'];

// Tells whether the popup runs on an Apple platform, where the modifier keys have different names.
const IS_APPLE = /Mac|iPhone|iPad|iPod/.test(navigator.platform);

// Maps each shortcut modifier to the name of its key on this platform.
const MODIFIER_LABELS = IS_APPLE
? { ctrl: 'Control', alt: 'Option', shift: 'Shift', meta: 'Command' }
: { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', meta: 'Meta' };

// Lists the KeyboardEvent.key values of modifier and lock keys, which can only accompany the main key of a shortcut and never be the main key themselves.
const MODIFIER_KEY_VALUES = [
    'Control', 'Alt', 'AltGraph', 'Shift', 'Meta', 'OS', 'Super', 'Hyper',
'Fn', 'FnLock', 'CapsLock', 'NumLock', 'ScrollLock', 'Symbol', 'SymbolLock',
];

// ---- State -----------------------------------------------------------

// Holds the default settings for this device, which are set once the settings have loaded.
let defaultSettings = null;

// Holds the keys of every on/off setting. Each key is also the identifier of its checkbox.
let toggleKeys = [];

// Holds the selected value of every segmented setting.
const selectedValues = {};

// Holds the current keyboard shortcut, or null when none is set.
let currentShortcut = null;

// Tells whether the shortcut recorder is waiting for a key combination.
let recordingShortcut = false;

// ---- Settings controls -----------------------------------------------

// Reads a list textarea and returns its non-empty lines as trimmed entries.
function readList(id) {
    return $(id).value.split('\n').map((line) => line.trim()).filter(Boolean);
}

// Selects a value of a segmented setting, and updates its buttons, its hint if it has one, and the parts of the popup that depend on it.
function selectValue(key, value) {
    const { buttons, hintId, hints, onSelect } = SEGMENTED_SETTINGS[key];
    selectedValues[key] = value;
    for (const [buttonValue, id] of Object.entries(buttons)) {
        $(id).classList.toggle('active', buttonValue === value);
    }
    if (hintId) $(hintId).textContent = hints[value];
    if (onSelect) onSelect(value);
}

// Fills every control with the values of a settings object.
function render(settings) {
    for (const key of Object.keys(SEGMENTED_SETTINGS)) selectValue(key, settings[key]);
    for (const key of LIST_SETTINGS) $(key).value = settings[key].join('\n');
    for (const key of toggleKeys) $(key).checked = settings[key];
    currentShortcut = settings.shortcut;
    recordingShortcut = false;
    renderShortcut();
}

// Saves the state of every control to local storage.
function save() {
    const values = { ...selectedValues, shortcut: currentShortcut };
    for (const key of LIST_SETTINGS) values[key] = readList(key);
    for (const key of toggleKeys) values[key] = $(key).checked;
    chrome.storage.local.set(values);
}

// ---- Keyboard shortcut recorder --------------------------------------

// Returns the readable name of a KeyboardEvent.code, such as F for KeyF, 1 for Digit1, Num 1 for Numpad1, and Up for ArrowUp. Other codes are shown as they are.
function formatKeyCode(code) {
    if (/^(Key|Digit)./.test(code)) return code.replace(/^(Key|Digit)/, '');
    if (code.startsWith('Numpad')) return `Num ${code.slice('Numpad'.length)}`;
    if (code.startsWith('Arrow')) return code.slice('Arrow'.length);
    return code;
}

// Returns the readable form of a shortcut, such as Ctrl + Alt + F. A shortcut without a main key shows only its modifiers.
function formatShortcut(shortcut) {
    const parts = SHORTCUT_MODIFIERS.filter((modifier) => shortcut[modifier]).map((modifier) => MODIFIER_LABELS[modifier]);
    if (shortcut.code) parts.push(formatKeyCode(shortcut.code));
    return parts.join(' + ');
}

// Shows the recorder in its current state. While recording, it previews the keys that are held, if any.
function renderShortcut(preview = null) {
    const recorder = $('shortcutRecorder');
    recorder.classList.toggle('recording', recordingShortcut);
    $('shortcutClear').disabled = recordingShortcut || !currentShortcut;
    if (recordingShortcut) {
        recorder.textContent = (preview && formatShortcut(preview)) || 'Press a key combination';
    } else {
        recorder.textContent = currentShortcut ? formatShortcut(currentShortcut) : 'None';
    }
}

// Starts waiting for a key combination.
function startRecording() {
    recordingShortcut = true;
    renderShortcut();
}

// Stops waiting for a key combination. The recorder loses focus, so that the release of a key such as Space or Enter cannot activate it again.
function stopRecording() {
    if (!recordingShortcut) return;
    recordingShortcut = false;
    $('shortcutRecorder').blur();
    renderShortcut();
}

// Records the next key combination while the recorder waits, and keeps every key event away from the rest of the popup.
// A main key pressed together with a required modifier saves the shortcut. Escape alone cancels, and any other main key is ignored.
// Modifier keys update the preview as they are pressed and released.
function onRecorderKeyEvent(event) {
    if (!recordingShortcut) return;
    event.preventDefault();
    event.stopPropagation();

    const shortcut = getShortcutFromEvent(event);
    const isMainKey = event.type === 'keydown' && !MODIFIER_KEY_VALUES.includes(event.key);
    if (isMainKey && hasRequiredModifier(shortcut)) {
        currentShortcut = shortcut;
        stopRecording();
        save();
        return;
    }
    if (isMainKey && event.key === 'Escape') {
        stopRecording();
        return;
    }
    if (!isMainKey) shortcut.code = '';
    renderShortcut(shortcut);
}

// ---- Boot ------------------------------------------------------------

// Keeps the page hidden until the screen size decision is known, so that the layout does not jump.
document.documentElement.style.visibility = 'hidden';

// Loads the settings, shows them, and only then starts listening for changes, so that nothing is saved before the real values are shown.
loadSettings((settings, isLargeScreen) => {
    defaultSettings = buildDefaultSettings(isLargeScreen);
    toggleKeys = Object.keys(defaultSettings).filter((key) => typeof defaultSettings[key] === 'boolean');
    document.documentElement.classList.toggle(SMALL_SCREEN_CLASS, !isLargeScreen);
    render(settings);

    // Saves after every change. A segmented button updates its setting first.
    for (const [key, { buttons }] of Object.entries(SEGMENTED_SETTINGS)) {
        for (const [value, id] of Object.entries(buttons)) {
            $(id).addEventListener('click', () => {
                selectValue(key, value);
                save();
            });
        }
    }
    for (const key of LIST_SETTINGS) $(key).addEventListener('input', save);
    for (const key of toggleKeys) $(key).addEventListener('change', save);

    // Starts or cancels recording on a click, and cancels it whenever the recorder or the popup loses focus.
    $('shortcutRecorder').addEventListener('click', () => {
        if (recordingShortcut) {
            stopRecording();
        } else {
            startRecording();
        }
    });
    $('shortcutRecorder').addEventListener('blur', stopRecording);
    window.addEventListener('blur', stopRecording);
    document.addEventListener('keydown', onRecorderKeyEvent, true);
    document.addEventListener('keyup', onRecorderKeyEvent, true);

    // Removes the keyboard shortcut.
    $('shortcutClear').addEventListener('click', () => {
        currentShortcut = null;
        renderShortcut();
        save();
    });

    // Wipes local storage, then persists the defaults for the current screen size, so that later browser starts never overwrite them.
    $('restoreDefaults').addEventListener('click', () => {
        chrome.storage.local.clear(() => {
            chrome.storage.local.set(defaultSettings, () => render(defaultSettings));
        });
    });

    document.documentElement.style.visibility = '';
});

// Opens external links in a new browser tab and closes the popup.
$('openLink').addEventListener('click', (event) => {
    event.preventDefault();
    chrome.tabs.create({ url: event.currentTarget.href });
    window.close();
});
