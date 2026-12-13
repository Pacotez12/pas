use chrono::{
    DateTime, Datelike, Duration, LocalResult, NaiveDate, NaiveTime, TimeZone, Timelike, Weekday,
};
use serde::{Deserialize, Deserializer, Serialize, Serializer};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Schedule {
    DaysAt {
        days: u8,
        time: NaiveTime,
    },
    EveryHours {
        n: u8,
        from: NaiveTime,
        to: NaiveTime,
    },
    Weekly {
        day: Weekday,
        time: NaiveTime,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ScheduleError {
    #[error("Elegí al menos un día para la tarea recurrente.")]
    NoDays,
    #[error("Los días de la semana no son válidos.")]
    InvalidDayBitmask,
    #[error("El intervalo de horas debe ser 1, 2, 3, 4, 6, 8 o 12.")]
    InvalidHoursInterval,
    #[error("La hora de inicio no puede ser mayor que la de fin.")]
    InvalidWindow,
}

const ALLOWED_HOURS: [u8; 7] = [1, 2, 3, 4, 6, 8, 12];

impl Schedule {
    pub fn validate(&self) -> Result<(), ScheduleError> {
        match *self {
            Schedule::DaysAt { days, .. } => {
                if days == 0 {
                    return Err(ScheduleError::NoDays);
                }
                if days & !0x7f != 0 {
                    return Err(ScheduleError::InvalidDayBitmask);
                }
                Ok(())
            }
            Schedule::EveryHours { n, from, to } => {
                if !ALLOWED_HOURS.contains(&n) {
                    return Err(ScheduleError::InvalidHoursInterval);
                }
                if from > to {
                    return Err(ScheduleError::InvalidWindow);
                }
                Ok(())
            }
            Schedule::Weekly { .. } => Ok(()),
        }
    }

    pub fn next_after<Tz: TimeZone>(&self, t: DateTime<Tz>) -> DateTime<Tz> {
        let tz = t.timezone();
        let base_date = t.date_naive();
        match *self {
            Schedule::DaysAt { days, time } => {
                let valid_days = days & 0x7f;
                if valid_days == 0 {
                    return t + Duration::days(1);
                }
                for offset in -1..=14 {
                    let d = base_date + Duration::days(offset);
                    let bit = 1u8 << d.weekday().num_days_from_monday();
                    if valid_days & bit != 0
                        && let Some(cand) = resolve_local(&tz, d, time)
                        && cand > t
                    {
                        return cand;
                    }
                }
                t + Duration::days(1)
            }
            Schedule::EveryHours { n, from, to } => {
                if !ALLOWED_HOURS.contains(&n) || from > to {
                    return t + Duration::hours(1);
                }
                let from_min = from.hour() * 60 + from.minute();
                let to_min = to.hour() * 60 + to.minute();
                let step = u32::from(n) * 60;
                let mut slots = Vec::new();
                let mut m = from_min;
                while m <= to_min && m < 24 * 60 {
                    if let Some(slot) = NaiveTime::from_num_seconds_from_midnight_opt(m * 60, 0) {
                        slots.push(slot);
                    }
                    m += step;
                }
                for offset in -1..=2 {
                    let d = base_date + Duration::days(offset);
                    for &slot in &slots {
                        if let Some(cand) = resolve_local(&tz, d, slot)
                            && cand > t
                        {
                            return cand;
                        }
                    }
                }
                t + Duration::hours(i64::from(n))
            }
            Schedule::Weekly { day, time } => {
                for offset in -1..=14 {
                    let d = base_date + Duration::days(offset);
                    if d.weekday() == day
                        && let Some(cand) = resolve_local(&tz, d, time)
                        && cand > t
                    {
                        return cand;
                    }
                }
                t + Duration::days(7)
            }
        }
    }

    pub fn upcoming<Tz: TimeZone>(&self, t: DateTime<Tz>, count: usize) -> Vec<DateTime<Tz>> {
        let mut out = Vec::with_capacity(count);
        let mut cursor = t;
        for _ in 0..count {
            let next = self.next_after(cursor);
            cursor = next.clone();
            out.push(next);
        }
        out
    }
}

fn resolve_local<Tz: TimeZone>(tz: &Tz, date: NaiveDate, time: NaiveTime) -> Option<DateTime<Tz>> {
    let naive = date.and_time(time);
    match tz.from_local_datetime(&naive) {
        LocalResult::Single(dt) => Some(dt),
        LocalResult::Ambiguous(earliest, _latest) => Some(earliest),
        LocalResult::None => {
            for mins in 1..=1440 {
                let shifted = naive + Duration::minutes(mins);
                match tz.from_local_datetime(&shifted) {
                    LocalResult::Single(dt) => return Some(dt),
                    LocalResult::Ambiguous(earliest, _) => return Some(earliest),
                    LocalResult::None => continue,
                }
            }
            None
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum ScheduleWire {
    DaysAt {
        days: u8,
        #[serde(with = "hm_serde")]
        time: NaiveTime,
    },
    EveryHours {
        n: u8,
        #[serde(default = "default_from", with = "hm_serde")]
        from: NaiveTime,
        #[serde(default = "default_to", with = "hm_serde")]
        to: NaiveTime,
    },
    Weekly {
        #[serde(with = "weekday_serde")]
        day: Weekday,
        #[serde(with = "hm_serde")]
        time: NaiveTime,
    },
}

fn default_from() -> NaiveTime {
    NaiveTime::from_hms_opt(8, 0, 0).expect("valid 08:00")
}

fn default_to() -> NaiveTime {
    NaiveTime::from_hms_opt(20, 0, 0).expect("valid 20:00")
}

impl Serialize for Schedule {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let wire = match self {
            Schedule::DaysAt { days, time } => ScheduleWire::DaysAt {
                days: *days,
                time: *time,
            },
            Schedule::EveryHours { n, from, to } => ScheduleWire::EveryHours {
                n: *n,
                from: *from,
                to: *to,
            },
            Schedule::Weekly { day, time } => ScheduleWire::Weekly {
                day: *day,
                time: *time,
            },
        };
        wire.serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for Schedule {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let wire = ScheduleWire::deserialize(deserializer)?;
        Ok(match wire {
            ScheduleWire::DaysAt { days, time } => Schedule::DaysAt { days, time },
            ScheduleWire::EveryHours { n, from, to } => Schedule::EveryHours { n, from, to },
            ScheduleWire::Weekly { day, time } => Schedule::Weekly { day, time },
        })
    }
}

mod hm_serde {
    use chrono::NaiveTime;
    use serde::{Deserialize, Deserializer, Serializer, de};

    pub fn serialize<S: Serializer>(time: &NaiveTime, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&time.format("%H:%M").to_string())
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<NaiveTime, D::Error> {
        let s = String::deserialize(d)?;
        NaiveTime::parse_from_str(s.trim(), "%H:%M")
            .map_err(|_| de::Error::custom(format!("Hora inválida '{s}': usá formato HH:MM.")))
    }
}

mod weekday_serde {
    use chrono::Weekday;
    use serde::{Deserialize, Deserializer, Serializer, de};

    pub fn serialize<S: Serializer>(day: &Weekday, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_u8(day.num_days_from_monday() as u8)
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Weekday, D::Error> {
        let idx = u8::deserialize(d)?;
        match idx {
            0 => Ok(Weekday::Mon),
            1 => Ok(Weekday::Tue),
            2 => Ok(Weekday::Wed),
            3 => Ok(Weekday::Thu),
            4 => Ok(Weekday::Fri),
            5 => Ok(Weekday::Sat),
            6 => Ok(Weekday::Sun),
            _ => Err(de::Error::custom(format!(
                "Día inválido '{idx}': debe estar entre 0 (lunes) y 6 (domingo)."
            ))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{Datelike, FixedOffset, LocalResult, NaiveDate, NaiveDateTime, Timelike};

    /// Zona horaria de prueba con cambio de horario (DST):
    /// - 2026-03-08 02:00..03:00 NO existe (salta de -05:00 a -04:00)
    /// - 2026-11-01 01:00..02:00 se repite (vuelve de -04:00 a -05:00)
    #[derive(Debug, Clone, Copy)]
    struct FakeDstTz;

    impl TimeZone for FakeDstTz {
        type Offset = FixedOffset;

        fn from_offset(_offset: &Self::Offset) -> Self {
            FakeDstTz
        }

        fn offset_from_local_date(&self, local: &NaiveDate) -> LocalResult<Self::Offset> {
            let spring = NaiveDate::from_ymd_opt(2026, 3, 8).unwrap();
            let fall = NaiveDate::from_ymd_opt(2026, 11, 1).unwrap();
            let off = if *local >= spring && *local < fall {
                FixedOffset::west_opt(4 * 3600).unwrap()
            } else {
                FixedOffset::west_opt(5 * 3600).unwrap()
            };
            LocalResult::Single(off)
        }

        fn offset_from_local_datetime(&self, local: &NaiveDateTime) -> LocalResult<Self::Offset> {
            let spring_start = NaiveDate::from_ymd_opt(2026, 3, 8)
                .unwrap()
                .and_hms_opt(2, 0, 0)
                .unwrap();
            let spring_end = NaiveDate::from_ymd_opt(2026, 3, 8)
                .unwrap()
                .and_hms_opt(3, 0, 0)
                .unwrap();
            let fall_start = NaiveDate::from_ymd_opt(2026, 11, 1)
                .unwrap()
                .and_hms_opt(1, 0, 0)
                .unwrap();
            let fall_end = NaiveDate::from_ymd_opt(2026, 11, 1)
                .unwrap()
                .and_hms_opt(2, 0, 0)
                .unwrap();
            let est = FixedOffset::west_opt(5 * 3600).unwrap();
            let edt = FixedOffset::west_opt(4 * 3600).unwrap();
            if *local >= spring_start && *local < spring_end {
                LocalResult::None
            } else if *local >= fall_start && *local < fall_end {
                LocalResult::Ambiguous(edt, est)
            } else if *local >= spring_end && *local < fall_start {
                LocalResult::Single(edt)
            } else {
                LocalResult::Single(est)
            }
        }

        fn offset_from_utc_date(&self, utc: &NaiveDate) -> Self::Offset {
            self.offset_from_local_date(utc).single().unwrap()
        }

        fn offset_from_utc_datetime(&self, utc: &NaiveDateTime) -> Self::Offset {
            let spring_utc = NaiveDate::from_ymd_opt(2026, 3, 8)
                .unwrap()
                .and_hms_opt(7, 0, 0)
                .unwrap();
            let fall_utc = NaiveDate::from_ymd_opt(2026, 11, 1)
                .unwrap()
                .and_hms_opt(6, 0, 0)
                .unwrap();
            if *utc >= spring_utc && *utc < fall_utc {
                FixedOffset::west_opt(4 * 3600).unwrap()
            } else {
                FixedOffset::west_opt(5 * 3600).unwrap()
            }
        }
    }

    fn t(h: u32, m: u32) -> NaiveTime {
        NaiveTime::from_hms_opt(h, m, 0).unwrap()
    }

    #[test]
    fn weekdays_0830_from_friday_0900() {
        let sched = Schedule::DaysAt {
            days: 0b001_1111, // lun..vie
            time: t(8, 30),
        };
        let fri = FixedOffset::west_opt(3 * 3600)
            .unwrap()
            .with_ymd_and_hms(2026, 12, 4, 9, 0, 0)
            .unwrap();
        assert_eq!(fri.weekday(), Weekday::Fri);
        let next5 = sched.upcoming(fri, 5);
        assert_eq!(next5.len(), 5);
        let weekdays: Vec<Weekday> = next5.iter().map(|d| d.weekday()).collect();
        assert_eq!(
            weekdays,
            vec![
                Weekday::Mon,
                Weekday::Tue,
                Weekday::Wed,
                Weekday::Thu,
                Weekday::Fri
            ]
        );
        assert!(next5.iter().all(|d| d.hour() == 8 && d.minute() == 30));
        assert_eq!(
            next5[0].date_naive(),
            NaiveDate::from_ymd_opt(2026, 12, 7).unwrap()
        );
    }

    #[test]
    fn every_3h_inside_window_only() {
        let sched = Schedule::EveryHours {
            n: 3,
            from: t(8, 0),
            to: t(20, 0),
        };
        let start = FixedOffset::west_opt(3 * 3600)
            .unwrap()
            .with_ymd_and_hms(2026, 12, 9, 21, 0, 0)
            .unwrap();
        let next6 = sched.upcoming(start, 6);
        let hours: Vec<u32> = next6.iter().map(|d| d.hour()).collect();
        assert_eq!(hours, vec![8, 11, 14, 17, 20, 8]);
        assert_eq!(
            next6[0].date_naive(),
            NaiveDate::from_ymd_opt(2026, 12, 10).unwrap()
        );
        assert_eq!(
            next6[5].date_naive(),
            NaiveDate::from_ymd_opt(2026, 12, 11).unwrap()
        );
    }

    #[test]
    fn weekly_monday_1000() {
        let sched = Schedule::Weekly {
            day: Weekday::Mon,
            time: t(10, 0),
        };
        let mon_0959 = FixedOffset::west_opt(0)
            .unwrap()
            .with_ymd_and_hms(2026, 12, 7, 9, 59, 0)
            .unwrap();
        let first = sched.next_after(mon_0959);
        assert_eq!(first.weekday(), Weekday::Mon);
        assert_eq!(first.hour(), 10);
        assert_eq!(
            first.date_naive(),
            NaiveDate::from_ymd_opt(2026, 12, 7).unwrap()
        );
        let second = sched.next_after(first);
        assert_eq!(
            second.date_naive(),
            NaiveDate::from_ymd_opt(2026, 12, 14).unwrap()
        );
    }

    #[test]
    fn nonexistent_local_time_moves_forward() {
        let sched = Schedule::DaysAt {
            days: 0b111_1111,
            time: t(2, 30),
        };
        let before_gap = FakeDstTz
            .with_ymd_and_hms(2026, 3, 8, 1, 50, 0)
            .single()
            .unwrap();
        let next = sched.next_after(before_gap);
        assert_eq!(
            next.date_naive(),
            NaiveDate::from_ymd_opt(2026, 3, 8).unwrap()
        );
        assert_eq!((next.hour(), next.minute()), (3, 0));
    }

    #[test]
    fn repeated_local_time_runs_once() {
        let sched = Schedule::DaysAt {
            days: 0b111_1111,
            time: t(1, 30),
        };
        let before_fold = FakeDstTz
            .with_ymd_and_hms(2026, 11, 1, 0, 50, 0)
            .single()
            .unwrap();
        let first = sched.next_after(before_fold);
        assert_eq!(
            first.date_naive(),
            NaiveDate::from_ymd_opt(2026, 11, 1).unwrap()
        );
        assert_eq!((first.hour(), first.minute()), (1, 30));
        // Al avanzar desde la primera aparición (EDT -04:00), NO repite 01:30 en EST (-05:00): salta al día siguiente.
        let second = sched.next_after(first);
        assert_eq!(
            second.date_naive(),
            NaiveDate::from_ymd_opt(2026, 11, 2).unwrap()
        );
    }

    #[test]
    fn no_days_is_error() {
        let sched = Schedule::DaysAt {
            days: 0,
            time: t(8, 30),
        };
        let err = sched.validate().unwrap_err();
        assert!(err.to_string().to_lowercase().contains("día"));
    }

    #[test]
    fn n_must_be_allowed_value() {
        for bad in [0, 5, 7, 9, 10, 24] {
            let sched = Schedule::EveryHours {
                n: bad,
                from: t(8, 0),
                to: t(20, 0),
            };
            let err = sched.validate().unwrap_err();
            assert!(err.to_string().to_lowercase().contains("horas"));
        }
        for good in [1, 2, 3, 4, 6, 8, 12] {
            let sched = Schedule::EveryHours {
                n: good,
                from: t(8, 0),
                to: t(20, 0),
            };
            assert!(sched.validate().is_ok());
        }
    }
}
