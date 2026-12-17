//! Global shortcut accelerator parsing and canonicalisation.
//!
//! This module is deliberately free of Tauri types: the persisted setting, the
//! settings contract and the registration module all need the same answer to
//! "is this a usable accelerator, and what is its canonical spelling", and a
//! pure function is the only way to test that answer without a desktop session.
//!
//! ## Why a canonical spelling at all
//!
//! The same combination arrives in many shapes: the panel records what the user
//! pressed (`Cmd+Shift+O` on macOS, `ctrl+shift+o` from a hand-edited settings
//! file, `Ctrl + Shift + O` with spaces from the recorder). The registration
//! layer needs one string to compare against the currently bound value, and the
//! settings contract needs one string to assert on, so every input is reduced
//! to `<modifiers>+<key>` with a fixed modifier order and a fixed key spelling.
//!
//! ## What is rejected on purpose
//!
//! A shortcut without a modifier is refused. A global shortcut owns the
//! combination for the whole machine, so binding a bare letter would swallow
//! that letter in every application while Orlaya runs. That is a data-loss
//! class of bug, not a preference, hence `Invalid` rather than "allowed but
//! discouraged".

use std::fmt;

/// Why an accelerator was refused, or why registration failed.
///
/// The codes are stable: the shell returns them to the panel and the panel maps
/// them to localised copy, so renaming one silently changes what the user reads.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShortcutError {
    /// The string is not a well-formed accelerator (empty token, several main
    /// keys, or no modifier at all).
    Invalid,
    /// The main key is not one this platform can register.
    Unsupported,
    /// Another application (or an earlier registration in this process) owns
    /// the combination.
    Conflict,
    /// The operating system refused the registration for another reason.
    Unavailable,
}

impl ShortcutError {
    /// The stable code handed to the panel and matched against its copy table.
    pub fn code(self) -> &'static str {
        match self {
            Self::Invalid => "shortcut_invalid",
            Self::Unsupported => "shortcut_unsupported",
            Self::Conflict => "shortcut_conflict",
            Self::Unavailable => "shortcut_unavailable",
        }
    }
}

impl fmt::Display for ShortcutError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.code())
    }
}

/// A parsed accelerator: the four modifiers plus one main key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Accelerator {
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub command: bool,
    pub key: String,
}

impl Accelerator {
    /// Canonical spelling, e.g. `Ctrl+Alt+Shift+Command+O`.
    ///
    /// The modifier order is fixed so two spellings of the same combination
    /// compare equal as strings; `key` is already canonical from `parse_key`.
    pub fn canonical(&self) -> String {
        let mut parts: Vec<&str> = Vec::new();
        if self.ctrl {
            parts.push("Ctrl");
        }
        if self.alt {
            parts.push("Alt");
        }
        if self.shift {
            parts.push("Shift");
        }
        if self.command {
            parts.push("Command");
        }
        parts.push(&self.key);
        parts.join("+")
    }

    /// The accelerator string the global-shortcut plugin parses.
    ///
    /// The plugin accepts `Ctrl` / `Alt` / `Shift` / `Cmd`, so the only rewrite
    /// needed is `Command` to `Cmd`. Keeping this separate from `canonical`
    /// means a plugin rename can never change what is stored on disk.
    pub fn plugin_accelerator(&self) -> String {
        let mut parts: Vec<&str> = Vec::new();
        if self.ctrl {
            parts.push("Ctrl");
        }
        if self.alt {
            parts.push("Alt");
        }
        if self.shift {
            parts.push("Shift");
        }
        if self.command {
            parts.push("Cmd");
        }
        parts.push(&self.key);
        parts.join("+")
    }
}

/// Parse one accelerator string into its canonical form.
///
/// `Ok(None)` means "not bound": an empty or whitespace-only string is how the
/// panel clears the shortcut. Every other refusal is an error, so a typo in a
/// hand-edited settings file falls back to unbound through the caller rather
/// than silently registering something the user did not ask for.
pub fn parse_accelerator(raw: &str) -> Result<Option<Accelerator>, ShortcutError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let mut ctrl = false;
    let mut alt = false;
    let mut shift = false;
    let mut command = false;
    let mut key: Option<String> = None;
    for token in trimmed.split('+') {
        let token = token.trim();
        if token.is_empty() {
            return Err(ShortcutError::Invalid);
        }
        match token.to_ascii_lowercase().as_str() {
            "ctrl" | "control" => ctrl = true,
            "alt" | "option" | "opt" => alt = true,
            "shift" => shift = true,
            "cmd" | "command" | "meta" | "super" | "win" => command = true,
            _ => {
                if key.is_some() {
                    // Two main keys: the combination has no defined meaning.
                    return Err(ShortcutError::Invalid);
                }
                key = Some(parse_key(token)?);
            }
        }
    }
    let Some(key) = key else {
        return Err(ShortcutError::Invalid);
    };
    if !(ctrl || alt || shift || command) {
        // See the module note: a bare key would be swallowed system-wide.
        return Err(ShortcutError::Invalid);
    }
    Ok(Some(Accelerator {
        ctrl,
        alt,
        shift,
        command,
        key,
    }))
}

/// Canonicalise one accelerator string, returning `None` when unbound.
pub fn canonicalize(raw: &str) -> Result<Option<String>, ShortcutError> {
    Ok(parse_accelerator(raw)?.map(|a| a.canonical()))
}

/// Map one main-key token to its canonical spelling.
fn parse_key(token: &str) -> Result<String, ShortcutError> {
    let upper = token.to_ascii_uppercase();
    let named = match upper.as_str() {
        "SPACE" | "SPACEBAR" => Some("Space"),
        "ENTER" | "RETURN" => Some("Enter"),
        "TAB" => Some("Tab"),
        "ESC" | "ESCAPE" => Some("Escape"),
        "BACKSPACE" => Some("Backspace"),
        "DELETE" | "DEL" => Some("Delete"),
        "HOME" => Some("Home"),
        "END" => Some("End"),
        "PAGEUP" | "PGUP" => Some("PageUp"),
        "PAGEDOWN" | "PGDN" => Some("PageDown"),
        "INSERT" | "INS" => Some("Insert"),
        "LEFT" | "ARROWLEFT" => Some("Left"),
        "RIGHT" | "ARROWRIGHT" => Some("Right"),
        "UP" | "ARROWUP" => Some("Up"),
        "DOWN" | "ARROWDOWN" => Some("Down"),
        "COMMA" | "," => Some("Comma"),
        "PERIOD" | "." => Some("Period"),
        "SLASH" | "/" => Some("Slash"),
        "SEMICOLON" | ";" => Some("Semicolon"),
        "QUOTE" | "'" => Some("Quote"),
        "BRACKETLEFT" | "[" => Some("BracketLeft"),
        "BRACKETRIGHT" | "]" => Some("BracketRight"),
        "BACKSLASH" | "\\" => Some("Backslash"),
        "MINUS" | "-" => Some("Minus"),
        "EQUAL" | "=" => Some("Equal"),
        "BACKQUOTE" | "`" => Some("Backquote"),
        _ => None,
    };
    if let Some(name) = named {
        return Ok(name.to_string());
    }
    // Single letters and digits are stored uppercase so `ctrl+shift+o` and
    // `Ctrl+Shift+O` are the same binding.
    let chars: Vec<char> = token.chars().collect();
    if chars.len() == 1 && chars[0].is_ascii_alphanumeric() {
        return Ok(chars[0].to_ascii_uppercase().to_string());
    }
    // Function keys F1..F24, with the number normalised (no leading zero).
    if let Some(number) = upper.strip_prefix('F') {
        if let Ok(n) = number.parse::<u8>() {
            if (1..=24).contains(&n) {
                return Ok(format!("F{n}"));
            }
        }
    }
    Err(ShortcutError::Unsupported)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lowercase_spellings_canonicalise_to_one_form() {
        assert_eq!(canonicalize("ctrl+shift+o").unwrap().as_deref(), Some("Ctrl+Shift+O"));
        assert_eq!(canonicalize("Ctrl+Shift+O").unwrap().as_deref(), Some("Ctrl+Shift+O"));
        assert_eq!(canonicalize("  Ctrl + Shift + O  ").unwrap().as_deref(), Some("Ctrl+Shift+O"));
    }

    #[test]
    fn modifier_order_is_fixed_regardless_of_input_order() {
        let expected = Some("Ctrl+Alt+Shift+Command+O");
        assert_eq!(canonicalize("Shift+Alt+Ctrl+Cmd+O").unwrap().as_deref(), expected);
        assert_eq!(canonicalize("Command+Ctrl+Shift+Alt+O").unwrap().as_deref(), expected);
    }

    #[test]
    fn command_aliases_collapse_to_command() {
        for alias in ["Cmd", "command", "META", "super", "Win"] {
            assert_eq!(
                canonicalize(&format!("{alias}+K")).unwrap().as_deref(),
                Some("Command+K"),
                "{alias} must be the meta modifier"
            );
        }
    }

    #[test]
    fn empty_input_means_unbound() {
        assert_eq!(canonicalize("").unwrap(), None);
        assert_eq!(canonicalize("   ").unwrap(), None);
    }

    #[test]
    fn a_shortcut_without_a_modifier_is_refused() {
        // A bare key would be swallowed in every application while Orlaya runs.
        assert_eq!(canonicalize("O"), Err(ShortcutError::Invalid));
        assert_eq!(canonicalize("F5"), Err(ShortcutError::Invalid));
    }

    #[test]
    fn malformed_combinations_are_refused() {
        for raw in ["Ctrl+", "Ctrl+Shift", "+O", "Ctrl+Shift+O+P", "Ctrl++O"] {
            assert_eq!(canonicalize(raw), Err(ShortcutError::Invalid), "{raw}");
        }
    }

    #[test]
    fn unknown_keys_are_unsupported_not_invalid() {
        assert_eq!(canonicalize("Ctrl+Shift+Foo"), Err(ShortcutError::Unsupported));
        assert_eq!(canonicalize("Ctrl+F25"), Err(ShortcutError::Unsupported));
    }

    #[test]
    fn named_and_symbol_keys_are_accepted() {
        for (raw, want) in [
            ("Ctrl+Shift+Space", "Ctrl+Shift+Space"),
            ("Ctrl+Enter", "Ctrl+Enter"),
            ("Ctrl+Esc", "Ctrl+Escape"),
            ("Ctrl+ArrowLeft", "Ctrl+Left"),
            ("Ctrl+,", "Ctrl+Comma"),
            ("Ctrl+Slash", "Ctrl+Slash"),
            ("Ctrl+F12", "Ctrl+F12"),
            ("Ctrl+1", "Ctrl+1"),
        ] {
            assert_eq!(canonicalize(raw).unwrap().as_deref(), Some(want), "{raw}");
        }
    }

    #[test]
    fn plugin_accelerator_rewrites_only_the_meta_modifier() {
        let acc = parse_accelerator("Command+Shift+O").unwrap().unwrap();
        // The canonical order is Ctrl, Alt, Shift, Command; only the meta name
        // differs between the stored form and the plugin form.
        assert_eq!(acc.canonical(), "Shift+Command+O");
        assert_eq!(acc.plugin_accelerator(), "Shift+Cmd+O");
        let acc = parse_accelerator("Ctrl+Alt+Shift+K").unwrap().unwrap();
        assert_eq!(acc.plugin_accelerator(), "Ctrl+Alt+Shift+K");
    }

    #[test]
    fn error_codes_are_stable() {
        assert_eq!(ShortcutError::Invalid.code(), "shortcut_invalid");
        assert_eq!(ShortcutError::Unsupported.code(), "shortcut_unsupported");
        assert_eq!(ShortcutError::Conflict.code(), "shortcut_conflict");
        assert_eq!(ShortcutError::Unavailable.code(), "shortcut_unavailable");
    }
}
