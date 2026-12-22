use std::{env, path::PathBuf};

use anyhow::{Context, bail};

#[derive(Clone)]
pub struct Config {
    pub port: u16,
    pub data_dir: PathBuf,
    /// If set, only this address can claim a new install.
    pub owner_email: Option<String>,
    pub ai: Option<Ai>,
    pub smtp: Option<Smtp>,
    pub lookup_url: String,
    /// Where push services can write if alerts from this server cause trouble.
    pub push_contact: String,
}

/// Any service with an OpenAI-style chat completions API.
#[derive(Clone)]
pub struct Ai {
    pub base_url: String,
    pub key: Option<String>,
    pub model: String,
    pub effort: Option<String>,
}

#[derive(Clone)]
pub struct Smtp {
    pub url: String,
    pub from: String,
}

fn var(k: &str) -> Option<String> {
    env::var(k).ok().map(|v| v.trim().to_owned()).filter(|v| !v.is_empty())
}

const OPENAI: &str = "https://api.openai.com/v1";

impl Config {
    pub fn from_env() -> anyhow::Result<Self> {
        let key = var("AI_API_KEY").or_else(|| var("OPENAI_API_KEY"));
        let base = var("AI_BASE_URL").map(|u| u.trim_end_matches('/').to_owned());
        let openai = base.as_deref().unwrap_or(OPENAI) == OPENAI;
        // A local model may not need a key, so a base URL alone is enough.
        let ai = if key.is_some() || (base.is_some() && !openai) {
            let model = match var("AI_MODEL") {
                Some(m) => m,
                None if openai => "gpt-6-luna".into(),
                None => bail!("Set AI_MODEL when using your own AI_BASE_URL"),
            };
            let effort = var("AI_REASONING_EFFORT").or_else(|| openai.then(|| "low".into())).filter(|e| e != "off");
            Some(Ai { base_url: base.unwrap_or_else(|| OPENAI.into()), key, model, effort })
        } else {
            None
        };
        let smtp = match (var("SMTP_URL"), var("SMTP_FROM")) {
            (Some(url), Some(from)) => Some(Smtp { url, from }),
            (None, None) => None,
            _ => bail!("Set both SMTP_URL and SMTP_FROM, or neither"),
        };
        Ok(Self {
            port: var("PORT").unwrap_or_else(|| "8080".into()).parse().context("PORT must be a number")?,
            data_dir: var("DATA_DIR").unwrap_or_else(|| "data".into()).into(),
            owner_email: var("OWNER_EMAIL").map(|e| e.to_lowercase()),
            ai,
            smtp,
            lookup_url: var("PRODUCT_LOOKUP_URL").unwrap_or_else(|| "https://world.openfoodfacts.org".into()),
            push_contact: var("PUSH_CONTACT").unwrap_or_else(|| "mailto:storehouse@example.com".into()),
        })
    }

    pub fn log_summary(&self) {
        match &self.ai {
            Some(ai) => tracing::info!("Photo reading: {} at {}", ai.model, ai.base_url),
            None => tracing::info!("Photo reading is off. Set AI_API_KEY to turn it on."),
        }
        if self.smtp.is_none() {
            tracing::warn!("Email isn't set up, so sign-in codes will be printed in this log. Set SMTP_URL and SMTP_FROM.");
        }
    }
}
