// All configuration comes from environment variables (Vercel → Settings →
// Environment Variables, locally .env.local). Nothing secret is in the repo.

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

function optional(name: string, fallback: string): string {
  return process.env[name] || fallback;
}

function number(name: string, fallback: number): number {
  const raw = process.env[name];
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export const env = {
  // Twilio
  get accountSid() {
    return required("TWILIO_ACCOUNT_SID");
  },
  get authToken() {
    return required("TWILIO_AUTH_TOKEN");
  },
  get apiKeySid() {
    return process.env.TWILIO_API_KEY_SID;
  },
  get apiKeySecret() {
    return process.env.TWILIO_API_KEY_SECRET;
  },
  get twilioNumber() {
    return required("TWILIO_PHONE_NUMBER");
  },

  // People
  get protectedPhone() {
    return required("PROTECTED_PERSON_PHONE");
  },
  get caregiverPhone() {
    return process.env.CAREGIVER_PHONE || "";
  },
  get protectedName() {
    return optional("PROTECTED_PERSON_NAME", "Mom");
  },
  get caregiverName() {
    return optional("CAREGIVER_NAME", "your family");
  },

  // Speech recognition
  get transcriptionEngine() {
    return optional("TRANSCRIPTION_ENGINE", "deepgram");
  },
  get transcriptionLanguage() {
    return optional("TRANSCRIPTION_LANGUAGE", "en-US");
  },
  /** "en" or "de": picks rules, hints and the recorded warning texts. */
  get lang(): "en" | "de" {
    return this.transcriptionLanguage.toLowerCase().startsWith("de") ? "de" : "en";
  },

  // App
  /** Public https address, exactly as Twilio calls it. Used for webhooks and signature checks. */
  get baseUrl() {
    return required("PUBLIC_BASE_URL").replace(/\/+$/, "");
  },
  get decisionLinkTtlMinutes() {
    return number("DECISION_LINK_TTL_MINUTES", 15);
  },
  get caregiverTimeoutSeconds() {
    return number("CAREGIVER_TIMEOUT_SECONDS", 90);
  },
  /** Hard limit for test calls, so a forgotten call does not burn money. */
  get callTimeLimitSeconds() {
    return number("CALL_TIME_LIMIT_SECONDS", 900);
  },
  get operatorPassword() {
    return process.env.OPERATOR_PASSWORD || "";
  },
  /** Only for local experiments with a tunnel; never set in production. */
  get skipSignatureCheck() {
    return process.env.SKIP_TWILIO_SIGNATURE === "1" && process.env.NODE_ENV !== "production";
  },
};
