const CRM_BASE_URL = "https://people-recruit.vercel.app";

const jobSelect = document.getElementById("job-select");
const nameInput = document.getElementById("name-input");
const positionInput = document.getElementById("position-input");
const locationInput = document.getElementById("location-input");
const emailInput = document.getElementById("email-input");
const phoneInput = document.getElementById("phone-input");
const telegramInput = document.getElementById("telegram-input");
const linksInput = document.getElementById("links-input");
const notesInput = document.getElementById("notes-input");
const importBtn = document.getElementById("import-btn");
const statusEl = document.getElementById("status");
const sourceMetaEl = document.getElementById("source-meta");
const siteBadgeEl = document.getElementById("site-badge");

/** @type {{ id: string; title: string; stageId: string }[]} */
let vacanciesCache = [];

/** @type {Record<string, unknown> | null} */
let lastScraped = null;

const touched = {
  name: false,
  position: false,
  location: false,
  email: false,
  phone: false,
  telegram: false,
  links: false,
  notes: false,
};

nameInput.addEventListener("input", () => {
  touched.name = true;
});
positionInput.addEventListener("input", () => {
  touched.position = true;
});
locationInput.addEventListener("input", () => {
  touched.location = true;
});
emailInput.addEventListener("input", () => {
  touched.email = true;
});
phoneInput.addEventListener("input", () => {
  touched.phone = true;
});
telegramInput.addEventListener("input", () => {
  touched.telegram = true;
});
linksInput.addEventListener("input", () => {
  touched.links = true;
});
notesInput.addEventListener("input", () => {
  touched.notes = true;
});

function setStatus(type, html) {
  statusEl.className = `status visible ${type}`;
  statusEl.innerHTML = html;
}

function clearStatus() {
  statusEl.className = "status";
  statusEl.textContent = "";
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fieldValue(input) {
  return input.value.trim() || undefined;
}

function setFieldIfUntouched(input, key, value) {
  if (!value) return;
  if (!touched[key] || !input.value.trim()) {
    input.value = value;
  }
}

function linksToText(links) {
  if (!Array.isArray(links)) return "";
  return links.filter(Boolean).join("\n");
}

function textToLinks(value) {
  return value
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function sourceBadgeClass(source) {
  if (source === "LinkedIn") return "linkedin";
  if (source === "Djinni") return "djinni";
  if (source === "Work.ua") return "workua";
  return "unknown";
}

function setSiteBadge(source) {
  siteBadgeEl.className = `site-badge visible ${sourceBadgeClass(source)}`;
  siteBadgeEl.textContent = source || "Unknown site";
}

function setSourceMeta(scraped) {
  if (!scraped) {
    sourceMetaEl.innerHTML =
      "Open LinkedIn, Djinni, or Work.ua candidate page.";
    return;
  }

  const lines = [
    scraped.source
      ? `<strong>Source:</strong> ${escapeHtml(String(scraped.source))}`
      : null,
    scraped.sourceUrl || scraped.resumeLink
      ? `<strong>URL:</strong> ${escapeHtml(String(scraped.sourceUrl || scraped.resumeLink))}`
      : null,
    scraped.salary
      ? `<strong>Salary:</strong> ${escapeHtml(String(scraped.salary))}`
      : null,
    scraped.experience
      ? `<strong>Experience:</strong> ${escapeHtml(String(scraped.experience))}`
      : null,
    scraped.english
      ? `<strong>English:</strong> ${escapeHtml(String(scraped.english))}`
      : null,
    scraped.category
      ? `<strong>Category:</strong> ${escapeHtml(String(scraped.category))}`
      : null,
    scraped.avatarUrl ? `<strong>Photo:</strong> знайдено` : null,
  ].filter(Boolean);

  sourceMetaEl.innerHTML =
    lines.join("<br />") || "Could not parse profile fields from this page.";
}

function fillEditableFields(scraped) {
  if (!scraped) return;

  setSiteBadge(scraped.source ? String(scraped.source) : "Unknown site");
  setSourceMeta(scraped);

  setFieldIfUntouched(
    nameInput,
    "name",
    scraped.fullName || scraped.name,
  );
  setFieldIfUntouched(
    positionInput,
    "position",
    scraped.position || scraped.headline,
  );
  setFieldIfUntouched(locationInput, "location", scraped.location);
  setFieldIfUntouched(emailInput, "email", scraped.email);
  setFieldIfUntouched(phoneInput, "phone", scraped.phone);
  setFieldIfUntouched(telegramInput, "telegram", scraped.telegram);
  setFieldIfUntouched(
    linksInput,
    "links",
    linksToText(scraped.links),
  );
  setFieldIfUntouched(
    notesInput,
    "notes",
    scraped.summary || scraped.notes,
  );
}

async function apiRequest(path, options = {}) {
  const response = await fetch(`${CRM_BASE_URL}${path}`, {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(options.headers ?? {}),
    },
    ...options,
  });

  const text = await response.text();
  let data = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!response.ok) {
    throw new Error(data.error ?? `Request failed (${response.status})`);
  }

  return data;
}

function getSelectedVacancy() {
  const option = jobSelect.selectedOptions[0];
  if (!option?.value) return null;

  const stageId = option.dataset.stageId;
  if (!stageId) return null;

  return {
    jobId: option.value,
    stageId,
  };
}

async function loadVacancies() {
  try {
    const vacancies = await apiRequest("/api/vacancies");
    vacanciesCache = Array.isArray(vacancies) ? vacancies : [];

    jobSelect.innerHTML = "";

    if (vacanciesCache.length === 0) {
      jobSelect.innerHTML =
        '<option value="">No open vacancies found</option>';
      jobSelect.disabled = true;
      importBtn.disabled = true;
      setStatus("warning", "Create an open vacancy in PeopleRecruit first.");
      return;
    }

    for (const vacancy of vacanciesCache) {
      const option = document.createElement("option");
      option.value = vacancy.id;
      option.dataset.stageId = vacancy.stageId;
      option.textContent = vacancy.title;
      jobSelect.appendChild(option);
    }

    jobSelect.disabled = false;
    importBtn.disabled = false;
    clearStatus();
  } catch (error) {
    vacanciesCache = [];
    jobSelect.innerHTML = '<option value="">Unable to load vacancies</option>';
    jobSelect.disabled = true;
    importBtn.disabled = true;
    setStatus(
      "error",
      `${escapeHtml(error.message)}<br />Make sure you are logged into <a href="${CRM_BASE_URL}/login" target="_blank" rel="noreferrer">PeopleRecruit</a>.`,
    );
  }
}

function buildRawInput(scraped, fields) {
  return [
    fields.name,
    fields.position,
    fields.location,
    fields.email,
    fields.phone,
    fields.telegram,
    fields.sourceUrl,
    ...(fields.links ?? []),
    fields.notes,
    scraped?.salary ? `Salary: ${scraped.salary}` : null,
    scraped?.experience ? `Experience: ${scraped.experience}` : null,
    scraped?.english ? `English: ${scraped.english}` : null,
    scraped?.category ? `Category: ${scraped.category}` : null,
    scraped?.source ? `Source: ${scraped.source}` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

function resolveApplicationSource(scraped) {
  if (scraped?.applicationSource) return scraped.applicationSource;
  if (scraped?.source === "LinkedIn") return "LINKEDIN";
  if (scraped?.source === "Djinni") return "DJINNI";
  // Work.ua has no dedicated enum yet.
  return "MANUAL";
}

async function scrapeActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    throw new Error("No active browser tab found.");
  }

  const tabUrl = tab.url ?? "";
  if (!/linkedin\.com|djinni\.co|work\.ua/i.test(tabUrl)) {
    setSiteBadge("Unknown site");
    throw new Error(
      "Unsupported page. Open LinkedIn, Djinni, or Work.ua candidate profile.",
    );
  }

  if (/linkedin\.com/i.test(tabUrl)) setSiteBadge("LinkedIn");
  else if (/djinni\.co/i.test(tabUrl)) setSiteBadge("Djinni");
  else if (/work\.ua/i.test(tabUrl)) setSiteBadge("Work.ua");

  async function requestScrape() {
    return chrome.tabs.sendMessage(tab.id, { type: "PR_SCRAPE_CANDIDATE" });
  }

  let result;
  try {
    result = await requestScrape();
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["content.js"],
    });
    result = await requestScrape();
  }

  if (!result) {
    throw new Error("Could not read data from the active page.");
  }

  if (result.error) {
    throw new Error(result.error);
  }

  if (!result.fullName && !result.name && !result.sourceUrl && !result.resumeLink) {
    throw new Error("Could not parse candidate name or profile URL.");
  }

  return result;
}

function readEditableFields(scraped) {
  const sourceUrl =
    scraped?.sourceUrl || scraped?.resumeLink || undefined;

  return {
    name: fieldValue(nameInput) ?? scraped?.fullName ?? scraped?.name,
    position:
      fieldValue(positionInput) ?? scraped?.position ?? scraped?.headline,
    location: fieldValue(locationInput) ?? scraped?.location,
    email: fieldValue(emailInput) ?? scraped?.email,
    phone: fieldValue(phoneInput) ?? scraped?.phone,
    telegram: fieldValue(telegramInput) ?? scraped?.telegram,
    links: textToLinks(linksInput.value).length
      ? textToLinks(linksInput.value)
      : scraped?.links ?? [],
    notes: fieldValue(notesInput) ?? scraped?.summary ?? scraped?.notes,
    sourceUrl,
  };
}

async function refreshPreview() {
  try {
    const scraped = await scrapeActiveTab();
    lastScraped = scraped;
    fillEditableFields(scraped);
    clearStatus();
  } catch (error) {
    lastScraped = null;
    setSourceMeta(null);
    setStatus("info", escapeHtml(error.message));
  }
}

async function handleImport() {
  const selection = getSelectedVacancy();

  if (!selection) {
    setStatus("error", "Select a vacancy with at least one pipeline stage.");
    return;
  }

  const { jobId, stageId } = selection;

  importBtn.disabled = true;
  jobSelect.disabled = true;
  clearStatus();
  setStatus("info", "Scraping profile and sending to CRM…");

  try {
    const scraped = lastScraped ?? (await scrapeActiveTab());
    lastScraped = scraped;
    fillEditableFields(scraped);

    const fields = readEditableFields(scraped);

    if (!fields.name && !fields.sourceUrl) {
      setStatus(
        "error",
        "Enter a candidate name or open a profile with a valid URL.",
      );
      return;
    }

    const payload = {
      jobId,
      stageId,
      name: fields.name,
      email: fields.email,
      phone: fields.phone,
      resumeLink: fields.sourceUrl,
      avatarUrl: scraped.avatarUrl,
      applicationSource: resolveApplicationSource(scraped),
      rawInput: buildRawInput(scraped, fields),
    };

    const result = await apiRequest("/api/candidates/import", {
      method: "POST",
      body: JSON.stringify(payload),
    });

    const profileUrl = `${CRM_BASE_URL}/candidates/${result.candidate.id}`;

    if (result.isDuplicate) {
      setStatus(
        "warning",
        `Candidate already exists in DB!<br /><a href="${profileUrl}" target="_blank" rel="noreferrer">Open profile in CRM</a>`,
      );
      return;
    }

    setStatus(
      "success",
      `Successfully imported!<br /><a href="${profileUrl}" target="_blank" rel="noreferrer">Open profile in CRM</a>`,
    );
  } catch (error) {
    setStatus("error", escapeHtml(error.message));
  } finally {
    importBtn.disabled = vacanciesCache.length === 0;
    jobSelect.disabled = vacanciesCache.length === 0;
  }
}

importBtn.addEventListener("click", () => {
  void handleImport();
});

document.addEventListener("DOMContentLoaded", () => {
  void loadVacancies().then(() => refreshPreview());
});
