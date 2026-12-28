use super::{history::Archive, yes};
use crate::board::Board;
use anyhow::{ensure, Context, Result};
use chrono::{DateTime, Days, Local, NaiveDate};
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize, Default, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub(super) enum Range {
    #[default]
    #[serde(rename = "yesterdayToNow")]
    YesterdayToNow,
    Since,
    Day,
    Week,
    Yesterday,
    Custom,
}

#[derive(Deserialize)]
pub struct Generation {
    pub(super) project: String,
    #[serde(default)]
    range: Range,
    from: Option<String>,
    to: Option<String>,
    #[serde(default = "yes")]
    earlier: bool,
    regenerate: Option<i64>,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum Comparison {
    Dates,
    Incremental,
    Overlapping,
}

pub(crate) struct Window {
    pub from: i64,
    pub to: i64,
    pub earlier: bool,
    pub historical: bool,
    pub compare: Comparison,
}
pub(super) struct Plan {
    pub window: Window,
    pub range: Range,
    pub advance: bool,
    pub replace: Option<i64>,
}

impl Generation {
    pub(super) fn plan(&self, archive: &Archive, now: DateTime<Local>) -> Result<Plan> {
        let today = now.date_naive();
        let at = now.timestamp_millis();
        const DAY: i64 = 86_400_000;
        let (range, advance, from, to) = if let Some(id) = self.regenerate {
            let old = archive.get(id)?;
            let from = old["from"]
                .as_i64()
                .context("Start a new briefing for this older report.")?;
            let end = old["to"].as_i64().context("Missing end time.")?;
            let rolling = old["baseline"] == true && Some(end) == archive.baseline();
            (
                serde_json::from_value(old["range"].clone())?,
                rolling,
                from,
                if rolling { at } else { end },
            )
        } else {
            let (start, end) = match self.range {
                Range::YesterdayToNow => (Board::day_start(today - Days::new(1)), at),
                // Both snapshot bounds are inclusive. Start immediately after
                // the last completed snapshot, even after several missed days.
                Range::Since => (
                    archive.baseline().map_or(at - DAY, |v| v.saturating_add(1)),
                    at,
                ),
                Range::Day => (at - DAY, at),
                Range::Week => (at - 7 * DAY, at),
                Range::Yesterday => (
                    Board::day_start(today - Days::new(1)),
                    Board::day_start(today) - 1,
                ),
                Range::Custom => {
                    let start = self
                        .from
                        .as_deref()
                        .context("Choose a start date.")?
                        .parse::<NaiveDate>()?;
                    let end = self
                        .to
                        .as_deref()
                        .context("Choose an end date.")?
                        .parse::<NaiveDate>()?;
                    ensure!(
                        start <= end && end <= today,
                        "Choose dates in order ending today or earlier."
                    );
                    (
                        Board::day_start(start),
                        if end == today {
                            at
                        } else {
                            Board::day_start(end + Days::new(1)) - 1
                        },
                    )
                }
            };
            (
                self.range,
                matches!(self.range, Range::Since | Range::YesterdayToNow),
                start,
                end,
            )
        };
        ensure!(
            from > 0 && from <= to && to <= at,
            "Invalid briefing period. Check your dates or system clock."
        );
        // An overlapping daily run keeps all dated activity, plus changes
        // such as note edits observed since a snapshot inside this window.
        let compare = if advance && range == Range::Since {
            Comparison::Incremental
        } else if advance
            && archive.checkpoint(self.regenerate)["at"]
                .as_i64()
                .is_some_and(|at| (from..=to).contains(&at))
        {
            Comparison::Overlapping
        } else {
            Comparison::Dates
        };
        Ok(Plan {
            range,
            advance,
            replace: self.regenerate,
            window: Window {
                from,
                to,
                earlier: self.earlier,
                historical: to < at,
                compare,
            },
        })
    }
}
