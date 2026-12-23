//! Sticker rules, shared by the server and (through WebAssembly) the phone.
//!
//! A household's stickers are a list of colours, each covering a number of
//! months, laid end to end from a start date. When the list runs out it begins
//! again. A colour that's removed leaves its months behind as a gap, so the
//! others keep their dates and still match what's on the shelf.

use chrono::{Datelike, Months, NaiveDate};
use serde::{Deserialize, Serialize};

pub const MAX_COLOURS: usize = 24;
pub const MAX_MONTHS: u32 = 60;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StickerConfig {
    /// First day covered by the first colour.
    pub start: NaiveDate,
    pub colours: Vec<Colour>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Colour {
    pub id: String,
    pub name: String,
    /// `#rrggbb`
    pub bg: String,
    pub months: u32,
    /// Removed: nothing expiring in these months gets a sticker.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub gap: bool,
}

/// A colour together with the dates it stands for. Saved on each entry, so
/// later changes to the colours never alter what is already on the shelf.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Sticker {
    pub id: String,
    pub name: String,
    pub bg: String,
    /// Readable text colour on top of `bg`.
    pub ink: String,
    pub start: NaiveDate,
    /// Last day covered.
    pub end: NaiveDate,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum Choice {
    Ok { sticker: Sticker },
    /// Before the period we're in now, or before the first colour starts, so
    /// there's no point stickering it.
    Past,
    /// So far ahead that the colour would come round more than once.
    TooFar,
    /// The colour for these months was removed.
    Gap,
}

impl StickerConfig {
    /// Seven colours of six months, on calendar half-years. A half-year that is
    /// nearly over is skipped, so a new household gets the most use from them.
    pub fn default_for(today: NaiveDate) -> Self {
        let from = today.checked_add_months(Months::new(1)).unwrap_or(today);
        let month = if from.month() > 6 { 7 } else { 1 };
        let start = NaiveDate::from_ymd_opt(from.year(), month, 1).unwrap_or(today);
        let colours = [
            ("red", "Red", "#c4231c"),
            ("orange", "Orange", "#f2820f"),
            ("yellow", "Yellow", "#f9d71c"),
            ("green", "Green", "#1b7f41"),
            ("blue", "Blue", "#1f5fbf"),
            ("purple", "Purple", "#663a9e"),
            ("pink", "Pink", "#f49ac1"),
        ];
        Self {
            start,
            colours: colours
                .map(|(id, name, bg)| Colour { id: id.into(), name: name.into(), bg: bg.into(), months: 6, gap: false })
                .into(),
        }
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.colours.is_empty() || self.colours.len() > MAX_COLOURS {
            return Err(format!("Use between 1 and {MAX_COLOURS} colours"));
        }
        if self.colours.iter().all(|c| c.gap) {
            return Err("Use at least one colour".into());
        }
        if !(2000..=2200).contains(&self.start.year()) {
            return Err("The start date is out of range".into());
        }
        for (i, c) in self.colours.iter().enumerate() {
            if c.name.trim().is_empty() || c.name.chars().count() > 30 {
                return Err("Every colour needs a short name".into());
            }
            if !(1..=MAX_MONTHS).contains(&c.months) {
                return Err(format!("{} must cover 1 to {MAX_MONTHS} months", c.name));
            }
            if parse_hex(&c.bg).is_none() {
                return Err(format!("{} has an invalid colour", c.name));
            }
            if self.colours[..i].iter().any(|o| o.id == c.id) {
                return Err("Two colours share an ID".into());
            }
        }
        Ok(())
    }

    fn span(&self) -> i64 {
        self.colours.iter().map(|c| c.months as i64).sum()
    }

    /// The `k`th period, counting from the start date. `k` may be negative.
    fn period(&self, k: i64) -> Option<Sticker> {
        let n = self.colours.len() as i64;
        let (cycle, i) = (k.div_euclid(n), k.rem_euclid(n) as usize);
        let before: i64 = self.colours[..i].iter().map(|c| c.months as i64).sum();
        let from = cycle * self.span() + before;
        let c = &self.colours[i];
        // Always counted from the start date, so month lengths can't cause drift.
        let start = add_months(self.start, from)?;
        let end = add_months(self.start, from + c.months as i64)?.pred_opt()?;
        Some(Sticker { id: c.id.clone(), name: c.name.clone(), bg: c.bg.clone(), ink: ink_for(&c.bg).into(), start, end })
    }

    fn index_of(&self, date: NaiveDate) -> Option<i64> {
        let months = (date.year() - self.start.year()) as i64 * 12 + date.month() as i64 - self.start.month() as i64;
        let n = self.colours.len() as i64;
        let first = (months - 1).div_euclid(self.span()) * n;
        (first..first + 3 * n).find(|&k| self.period(k).is_some_and(|p| p.start <= date && date <= p.end))
    }

    /// The sticker for something expiring on `date`. Covers the period we're in
    /// and one full round after it, but never anything before the start date:
    /// the colours only stand for the periods shown in settings.
    pub fn choose(&self, date: NaiveDate, today: NaiveDate) -> Choice {
        if self.validate().is_err() {
            return Choice::TooFar;
        }
        let (Some(k), Some(now)) = (self.index_of(date), self.index_of(today)) else { return Choice::TooFar };
        if k < now || k < 0 {
            return Choice::Past;
        }
        match self.period(k) {
            Some(_) if self.is_gap(k) => Choice::Gap,
            Some(sticker) if k <= now + self.colours.len() as i64 => Choice::Ok { sticker },
            _ => Choice::TooFar,
        }
    }

    fn is_gap(&self, k: i64) -> bool {
        self.colours[k.rem_euclid(self.colours.len() as i64) as usize].gap
    }

    fn round(&self, today: NaiveDate) -> std::ops::Range<i64> {
        if self.validate().is_err() {
            return 0..0;
        }
        let first = self.index_of(today).unwrap_or(0).max(0);
        first..first + self.colours.len() as i64
    }

    /// Each colour with its current or next dates, soonest first.
    pub fn windows(&self, today: NaiveDate) -> Vec<Sticker> {
        self.round(today).filter(|&k| !self.is_gap(k)).filter_map(|k| self.period(k)).collect()
    }

    /// Like `windows`, but with the gaps too, for changing the colours.
    pub fn schedule(&self, today: NaiveDate) -> Vec<Sticker> {
        self.round(today).filter_map(|k| self.period(k)).collect()
    }
}

fn add_months(d: NaiveDate, m: i64) -> Option<NaiveDate> {
    let months = Months::new(u32::try_from(m.unsigned_abs()).ok()?);
    if m < 0 { d.checked_sub_months(months) } else { d.checked_add_months(months) }
}

fn parse_hex(s: &str) -> Option<[f64; 3]> {
    let h = s.strip_prefix('#')?;
    if h.len() != 6 || !h.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let v = u32::from_str_radix(h, 16).ok()?;
    Some([(v >> 16) & 255, (v >> 8) & 255, v & 255].map(|c| c as f64 / 255.0))
}

/// Whichever of near-black or white has more contrast with `bg` (WCAG).
pub fn ink_for(bg: &str) -> &'static str {
    let [r, g, b] = parse_hex(bg)
        .unwrap_or([1.0; 3])
        .map(|c| if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055_f64).powf(2.4) });
    let l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if 1.05 / (l + 0.05) >= (l + 0.05) / 0.0583 { "#ffffff" } else { "#151817" }
}

#[derive(Deserialize)]
#[serde(tag = "fn", rename_all = "snake_case")]
enum Call {
    Default { today: NaiveDate },
    Validate { config: StickerConfig },
    Choose { config: StickerConfig, date: NaiveDate, today: NaiveDate },
    Windows { config: StickerConfig, today: NaiveDate },
    Schedule { config: StickerConfig, today: NaiveDate },
}

/// JSON in, JSON out: the interface the phone uses.
pub fn call_json(input: &[u8]) -> Vec<u8> {
    let out = serde_json::from_slice::<Call>(input).map_err(|e| e.to_string()).and_then(|c| {
        match c {
            Call::Default { today } => serde_json::to_value(StickerConfig::default_for(today)),
            Call::Validate { config } => serde_json::to_value(config.validate().err()),
            Call::Choose { config, date, today } => serde_json::to_value(config.choose(date, today)),
            Call::Windows { config, today } => serde_json::to_value(config.windows(today)),
            Call::Schedule { config, today } => serde_json::to_value(config.schedule(today)),
        }
        .map_err(|e| e.to_string())
    });
    let body = match out {
        Ok(v) => serde_json::json!({ "ok": v }),
        Err(e) => serde_json::json!({ "error": e }),
    };
    body.to_string().into_bytes()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(s: &str) -> NaiveDate {
        s.parse().unwrap()
    }
    fn name(c: &StickerConfig, date: &str, today: &str) -> String {
        match c.choose(d(date), d(today)) {
            Choice::Ok { sticker } => sticker.name,
            Choice::Past => "past".into(),
            Choice::TooFar => "too far".into(),
            Choice::Gap => "gap".into(),
        }
    }

    #[test]
    fn matches_the_design() {
        let t = "2026-12-22";
        let c = StickerConfig::default_for(d(t));
        assert_eq!(c.start, d("2027-01-01"));
        for (date, want) in [
            ("2026-11-30", "past"),
            ("2027-03-14", "Red"),
            ("2027-06-30", "Red"),
            ("2027-07-01", "Orange"),
            ("2029-03-31", "Blue"),
            ("2030-02-28", "Pink"),
            ("2030-06-30", "Pink"),
            ("2030-07-01", "too far"),
            ("2026-06-30", "past"),
        ] {
            assert_eq!(name(&c, date, t), want, "{date}");
        }
    }

    #[test]
    fn nothing_before_the_start_date() {
        // Today is before the colours start, so the half-year we're in has no colour,
        // even when the last colour in the list could have come round backwards.
        let mut c = StickerConfig::default_for(d("2026-12-22"));
        let red = c.colours[0].clone();
        c.colours.push(Colour { id: "red2".into(), ..red });
        for (date, want) in [("2026-12-31", "past"), ("2026-07-01", "past"), ("2027-01-01", "Red"), ("2030-07-01", "Red"), ("2031-01-01", "too far")] {
            assert_eq!(name(&c, date, "2026-12-22"), want, "{date}");
        }
        assert_eq!(c.windows(d("2026-12-22"))[0].start, d("2027-01-01"));
    }

    #[test]
    fn default_uses_the_current_half_unless_nearly_over() {
        assert_eq!(StickerConfig::default_for(d("2026-08-10")).start, d("2026-07-01"));
        assert_eq!(StickerConfig::default_for(d("2027-02-01")).start, d("2027-01-01"));
        assert_eq!(StickerConfig::default_for(d("2027-06-15")).start, d("2027-07-01"));
    }

    #[test]
    fn colours_come_round_again() {
        let c = StickerConfig::default_for(d("2026-12-22"));
        assert_eq!(name(&c, "2030-08-01", "2027-02-01"), "Red");
        let w = c.windows(d("2027-08-01"));
        assert_eq!((w.len(), w[0].name.as_str(), w[6].name.as_str()), (7, "Orange", "Red"));
        assert_eq!(w[6].start, d("2030-07-01"));
    }

    #[test]
    fn uneven_periods_leave_no_gaps() {
        let mut c = StickerConfig::default_for(d("2026-12-22"));
        c.start = d("2027-01-31");
        for (i, x) in c.colours.iter_mut().enumerate() {
            x.months = [1, 3, 12, 6, 2, 9, 5][i];
        }
        for k in -20..20 {
            let (a, b) = (c.period(k).unwrap(), c.period(k + 1).unwrap());
            assert_eq!(a.end.succ_opt().unwrap(), b.start);
            assert_eq!(c.index_of(a.start), Some(k));
            assert_eq!(c.index_of(a.end), Some(k));
        }
    }

    #[test]
    fn a_removed_colour_leaves_the_others_alone() {
        let t = "2027-02-01";
        let whole = StickerConfig::default_for(d(t));
        let mut c = whole.clone();
        c.colours[2].gap = true; // Yellow, Jan to Jun 2028
        for (date, want) in [("2027-12-31", "Orange"), ("2028-01-01", "gap"), ("2028-06-30", "gap"), ("2028-07-01", "Green"), ("2030-06-30", "Pink")] {
            assert_eq!(name(&c, date, t), want, "{date}");
        }
        let mut rest = whole.windows(d(t));
        rest.remove(2);
        assert_eq!(c.windows(d(t)), rest);
        assert_eq!(c.schedule(d(t)), whole.windows(d(t)));
        c.colours.iter_mut().for_each(|x| x.gap = true);
        assert!(c.validate().is_err());
    }

    #[test]
    fn one_colour_works() {
        let c = StickerConfig { start: d("2027-01-01"), colours: vec![Colour { id: "a".into(), name: "A".into(), bg: "#000000".into(), months: 1, gap: false }] };
        assert_eq!(name(&c, "2027-03-05", "2027-02-05"), "A");
        assert_eq!(name(&c, "2027-04-05", "2027-02-05"), "too far");
    }

    #[test]
    fn text_is_readable_on_every_default_colour() {
        let inks: Vec<_> = StickerConfig::default_for(d("2026-12-22")).colours.iter().map(|c| ink_for(&c.bg)).collect();
        let (w, k) = ("#ffffff", "#151817");
        assert_eq!(inks, [w, k, k, w, w, w, k]);
    }

    #[test]
    fn rejects_bad_setups() {
        let good = StickerConfig::default_for(d("2026-12-22"));
        let mut c = good.clone();
        c.colours[0].months = 0;
        assert!(c.validate().is_err());
        let mut c = good.clone();
        c.colours[0].bg = "red".into();
        assert!(c.validate().is_err());
        let mut c = good;
        c.colours.clear();
        assert!(c.validate().is_err());
    }
}
