/**
 * PeopleRecruit multi-site candidate parser (content script).
 * Modular parsers by hostname → normalized candidate shape.
 */
(function () {
  "use strict";

  if (window.__PR_CANDIDATE_PARSER__) return;
  window.__PR_CANDIDATE_PARSER__ = true;

  const EMAIL_PATTERN = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
  const TELEGRAM_PATTERN =
    /(?:t\.me\/|telegram\.me\/|@)([A-Za-z0-9_]{4,32})/i;
  const PHONE_PATTERN = /\+?\d[\d\s().-]{6,}\d/g;

  function cleanText(value) {
    return (value ?? "").replace(/\s+/g, " ").trim();
  }

  function uniqueStrings(values) {
    const seen = new Set();
    const out = [];
    for (const value of values) {
      const text = cleanText(value);
      if (!text) continue;
      const key = text.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(text);
    }
    return out;
  }

  function normalizeProfileUrl(url) {
    try {
      const parsed = new URL(url);
      parsed.hash = "";
      parsed.search = "";
      const pathname = parsed.pathname.replace(/\/$/, "");
      return `${parsed.protocol}//${parsed.host}${pathname}`;
    } catch {
      return url;
    }
  }

  function pickText(selectors) {
    for (const selector of selectors) {
      const element = document.querySelector(selector);
      const text = cleanText(element?.textContent);
      if (text) return text;
    }
    return undefined;
  }

  function pickAllTexts(selectors, limit = 12) {
    const results = [];
    for (const selector of selectors) {
      const elements = document.querySelectorAll(selector);
      for (const element of elements) {
        const text = cleanText(element.textContent);
        if (text) results.push(text);
        if (results.length >= limit) return uniqueStrings(results);
      }
    }
    return uniqueStrings(results);
  }

  function labeledValue(labels) {
    const nodes = document.querySelectorAll(
      "dt, th, .label, .profile-info-label, .card-header, li, p, div, span",
    );
    for (const node of nodes) {
      const label = cleanText(node.textContent).toLowerCase();
      if (!labels.some((item) => label === item || label.startsWith(`${item}:`) || label.startsWith(`${item} `))) {
        continue;
      }

      const sibling =
        node.nextElementSibling ||
        node.parentElement?.querySelector("dd, td, .value, .profile-info-value, a, span");
      const fromSibling = cleanText(sibling?.textContent);
      if (fromSibling && fromSibling.toLowerCase() !== label) return fromSibling;

      const match = cleanText(node.textContent).match(/[:：]\s*(.+)$/);
      if (match?.[1]) return cleanText(match[1]);
    }
    return undefined;
  }

  function findEmail() {
    const mailto = document.querySelector('a[href^="mailto:"]');
    if (mailto) {
      return cleanText(
        mailto.getAttribute("href")?.replace(/^mailto:/i, "").split("?")[0],
      );
    }

    const bodyText = document.body?.innerText ?? "";
    const match = bodyText.match(EMAIL_PATTERN);
    return match ? match[0].toLowerCase() : undefined;
  }

  function isLikelyDateString(value) {
    const text = cleanText(value);
    if (!text) return false;
    if (/^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$/.test(text)) return true;
    if (/^\d{4}[./-]\d{1,2}[./-]\d{1,2}$/.test(text)) return true;
    if (/^\d{1,2}[./-][A-Za-z]{3}[./-]\d{2,4}$/i.test(text)) return true;
    if (/^[A-Za-z]{3,9}\s+\d{4}$/i.test(text)) return true;
    return false;
  }

  function digitCount(value) {
    return (value.match(/\d/g) ?? []).length;
  }

  function isValidPhone(value) {
    const text = cleanText(value);
    if (!text || text.length < 7 || text.length > 32) return false;
    if (isLikelyDateString(text)) return false;

    const digits = digitCount(text);
    if (digits < 7 || digits > 15) return false;

    if (/^\d{1,4}(\.\d{1,4}){1,3}$/.test(text) && !/[+()]/.test(text)) {
      return false;
    }

    if (/^\+[\d\s().-]{6,}$/.test(text)) return true;
    if (/\(\d{2,5}\)/.test(text) && digits >= 7) return true;
    if (/[\d\s().-]*\d{3}[\s.-]\d{2,4}[\s.-]?\d{2,4}/.test(text) && digits >= 9) {
      return true;
    }

    return digits >= 10;
  }

  function normalizePhone(value) {
    return cleanText(value).replace(/^tel:/i, "").split("?")[0].trim();
  }

  function findPhone(root = document) {
    const telLinks = root.querySelectorAll('a[href^="tel:"]');
    for (const link of telLinks) {
      const raw = link.getAttribute("href")?.replace(/^tel:/i, "") ?? "";
      const phone = normalizePhone(raw);
      if (isValidPhone(phone)) return phone;
    }

    const contactSelectors = [
      ".pv-contact-info__contact-item a[href^='tel:']",
      "section.pv-contact-info a[href^='tel:']",
      "#top-card-text-details-contact-info a[href^='tel:']",
      ".pv-top-card--list-bullet a[href^='tel:']",
      ".contact-info__phone",
      ".pv-contact-info__ci-container span.t-14",
      "[data-test-icon='phone-handset-medium'] ~ span",
      "[data-test-icon='phone-handset-medium'] + span",
      "a[href*='tel:']",
      ".phone",
      "[class*='phone']",
    ];

    for (const selector of contactSelectors) {
      const elements = root.querySelectorAll(selector);
      for (const element of elements) {
        const href = element.getAttribute?.("href");
        const text = href?.startsWith("tel:")
          ? normalizePhone(href)
          : cleanText(element.textContent);
        if (isValidPhone(text)) return normalizePhone(text);
      }
    }

    const searchRoots = [
      root.querySelector?.(".pv-contact-info"),
      root.querySelector?.("#top-card-text-details-contact-info"),
      root.querySelector?.(".pv-top-card"),
      root.querySelector?.("main section:first-of-type"),
      root.querySelector?.("[class*='contact']"),
      root.body ?? root,
    ].filter(Boolean);

    for (const searchRoot of searchRoots) {
      const text = searchRoot?.textContent ?? "";
      const matches = text.match(PHONE_PATTERN) ?? [];
      for (const match of matches) {
        const phone = normalizePhone(match);
        if (isValidPhone(phone)) return phone;
      }
    }

    return undefined;
  }

  function findTelegram() {
    const links = document.querySelectorAll(
      'a[href*="t.me/"], a[href*="telegram.me/"], a[href*="telegram.org"]',
    );
    for (const link of links) {
      const href = link.getAttribute("href") ?? "";
      const match = href.match(TELEGRAM_PATTERN);
      if (match?.[1]) return `@${match[1]}`;
      const text = cleanText(link.textContent);
      if (text.startsWith("@") && text.length > 4) return text;
    }

    const bodyText = document.body?.innerText ?? "";
    const textMatch = bodyText.match(/(?:telegram|телеграм)\s*[:：]?\s*(@?[A-Za-z0-9_]{4,32})/i);
    if (textMatch?.[1]) {
      return textMatch[1].startsWith("@") ? textMatch[1] : `@${textMatch[1]}`;
    }

    const atMatch = bodyText.match(/(?:^|\s)(@[A-Za-z0-9_]{5,32})(?:\s|$)/);
    return atMatch?.[1];
  }

  function collectLinks(extraSelectors = []) {
    const selectors = [
      'a[href^="http"]',
      ...extraSelectors,
    ];
    const links = [];
    for (const selector of selectors) {
      const elements = document.querySelectorAll(selector);
      for (const element of elements) {
        const href = element.getAttribute("href");
        if (!href || !href.startsWith("http")) continue;
        try {
          const url = new URL(href);
          if (/linkedin\.com|djinni\.co|work\.ua|people-recruit/i.test(url.hostname)) {
            // keep profile/resume/social links; skip pure navigation chrome later
          }
          if (/login|signup|register|cookie|privacy|logout/i.test(url.pathname)) continue;
          links.push(url.toString());
        } catch {
          // ignore
        }
      }
    }
    return uniqueStrings(links).slice(0, 12);
  }

  function isUsableImageUrl(src) {
    if (!src || typeof src !== "string") return false;
    const trimmed = src.trim();
    if (!trimmed.startsWith("http")) return false;
    if (trimmed.startsWith("blob:") || trimmed.startsWith("data:")) return false;
    if (/ghost|placeholder|default-profile|static\.licdn\.com\/aero-v1\/images\/ghost/i.test(trimmed)) {
      return false;
    }
    return true;
  }

  function extractImageUrl(img) {
    if (!img) return undefined;

    const candidates = [];
    const directSrc = img.getAttribute("src");
    if (directSrc) candidates.push(directSrc);
    if (img.currentSrc) candidates.push(img.currentSrc);
    const delayed = img.getAttribute("data-delayed-url");
    if (delayed) candidates.push(delayed);
    const ghost = img.getAttribute("data-ghost-url");
    if (ghost) candidates.push(ghost);
    const srcset = img.getAttribute("srcset");
    if (srcset) {
      const parts = srcset
        .split(",")
        .map((part) => part.trim().split(/\s+/)[0])
        .filter(Boolean);
      candidates.push(...parts.reverse());
    }

    for (const candidate of candidates) {
      if (!isUsableImageUrl(candidate)) continue;
      try {
        const url = new URL(candidate);
        url.hash = "";
        return url.toString();
      } catch {
        return candidate.split("#")[0];
      }
    }

    return undefined;
  }

  function findProfileImage(extraSelectors = []) {
    const selectors = [
      "img.pv-top-card-profile-picture__image",
      "button.pv-top-card-profile-picture__image-button img",
      "img.pv-top-card-profile-picture__image--show",
      ".pv-top-card-profile-picture__image img",
      ".pv-top-card-profile-picture img",
      "button.pv-top-card-profile-picture img",
      'img[class*="EntityPhoto-profile"]',
      'img[class*="profile-photo"]',
      'img[class*="profile-picture"]',
      'img[alt*="profile photo" i]',
      ".profile-photo-edit__preview",
      "img[data-test-profile-photo]",
      ".presence-entity__image",
      "img.main-avatar",
      'img[src*="profile-displayphoto"]',
      'img[src*="media.licdn.com"]',
      'img[src*="djinni.co"]',
      'img[src*="work.ua"]',
      ".avatar img",
      "img.avatar",
      ...extraSelectors,
    ];

    for (const selector of selectors) {
      const elements = document.querySelectorAll(selector);
      for (const element of elements) {
        const url = extractImageUrl(element);
        if (url) return url;
      }
    }

    return undefined;
  }

  function isLikelyPersonName(value) {
    const text = cleanText(value);
    if (!text || text.length < 2 || text.length > 80) return false;
    if (!/[A-Za-z\u0400-\u04FF]/.test(text)) return false;
    if (/^[\d\s.,+]+$/.test(text)) return false;
    if (/^\d[\d\s.,]*$/.test(text)) return false;
    if (/^(followers?|following|connections?)$/i.test(text)) return false;
    return true;
  }

  function cleanPersonName(value) {
    let text = cleanText(value);
    if (!text) return "";

    text = text
      .replace(/\s*·\s*\d+(st|nd|rd|th)?.*$/i, "")
      .replace(/\s*\(\s*\d+[\d\s.,]*\s*\)\s*$/g, "")
      .replace(/\s+\d[\d\s.,]{2,}\s*$/g, "")
      .trim();

    return text;
  }

  function parseLinkedInName() {
    const selectors = [
      "main section:first-of-type h1.text-heading-xlarge",
      "main h1.text-heading-xlarge",
      "h1.text-heading-xlarge",
      'h1[class*="text-heading"]',
      ".pv-text-details__left-panel h1",
      "section.pv-top-card h1",
      ".ph5 h1",
      "main h1",
    ];

    for (const selector of selectors) {
      const elements = document.querySelectorAll(selector);
      for (const element of elements) {
        const text = cleanPersonName(element.textContent);
        if (isLikelyPersonName(text)) return text;
      }
    }

    const titleFallback = cleanPersonName(
      document.title.replace(/\s*\|\s*LinkedIn.*$/i, "").trim(),
    );
    if (isLikelyPersonName(titleFallback)) return titleFallback;

    return undefined;
  }

  function buildCandidate(partial) {
    const sourceUrl = normalizeProfileUrl(
      partial.sourceUrl ?? window.location.href.split("?")[0],
    );
    const notesParts = [
      partial.summary,
      partial.salary ? `Salary: ${partial.salary}` : null,
      partial.experience ? `Experience: ${partial.experience}` : null,
      partial.english ? `English: ${partial.english}` : null,
      partial.category ? `Category: ${partial.category}` : null,
    ].filter(Boolean);

    return {
      fullName: partial.fullName,
      position: partial.position,
      location: partial.location,
      email: partial.email,
      phone: partial.phone,
      telegram: partial.telegram,
      links: uniqueStrings(partial.links ?? []),
      summary: notesParts.join("\n") || undefined,
      source: partial.source,
      sourceUrl,
      avatarUrl: partial.avatarUrl,
      salary: partial.salary,
      experience: partial.experience,
      english: partial.english,
      category: partial.category,
      applicationSource: partial.applicationSource,
      // Back-compat aliases used by popup/import payload builders
      name: partial.fullName,
      headline: partial.position,
      resumeLink: sourceUrl,
      notes: notesParts.join("\n") || undefined,
    };
  }

  function parseLinkedIn() {
    const pathname = window.location.pathname;
    const isProfile = /\/in\//i.test(pathname) || /\/pub\//i.test(pathname);

    if (!isProfile) {
      return {
        error: "Open a LinkedIn candidate profile page (/in/username).",
      };
    }

    const fullName = parseLinkedInName();
    const position = pickText([
      "main .text-body-medium.break-words",
      "div.text-body-medium.break-words",
      ".pv-text-details__left-panel .text-body-medium",
      "[data-generated-suggestion-target]",
      "main .text-body-medium",
    ]);
    const location = pickText([
      "main .text-body-small.inline.t-black--light.break-words",
      ".pv-text-details__left-panel .text-body-small",
      "span.text-body-small.inline.t-black--light.break-words",
      ".top-card-layout__first-subline",
    ]);

    return buildCandidate({
      source: "LinkedIn",
      applicationSource: "LINKEDIN",
      fullName,
      position,
      location,
      email: findEmail(),
      phone: findPhone(),
      telegram: findTelegram(),
      links: collectLinks([
        'a[href*="linkedin.com/in/"]',
        ".pv-contact-info a[href^='http']",
      ]),
      summary: position,
      avatarUrl: findProfileImage(),
    });
  }

  function parseDjinniMetaFromText() {
    const body = document.body?.innerText ?? "";
    const salary =
      labeledValue(["salary", "зарплата", "$", "очікування"]) ||
      (body.match(/(?:\$|€|₴|грн|usd|uah)\s?[\d\s,.–-]+/i) ?? [])[0];
    const experience =
      labeledValue(["experience", "досвід", "опыт"]) ||
      (body.match(/(?:experience|досвід|опыт)\s*[:：]?\s*([^\n]+)/i) ?? [])[1];
    const english =
      labeledValue(["english", "англійська", "английский"]) ||
      (body.match(/(?:english|англійськ\w*|английск\w*)\s*[:：]?\s*([A-Ca-c][12]?|fluent|upper|intermediate|elementary|pre-intermediate|basic)/i) ??
        [])[0];
    const category =
      labeledValue(["category", "категорія", "категория", "domain"]) ||
      pickText([
        ".profile-details .category",
        ".candidate-header .badge",
        "[class*='category']",
      ]);

    return {
      salary: salary ? cleanText(salary) : undefined,
      experience: experience ? cleanText(experience) : undefined,
      english: english ? cleanText(english) : undefined,
      category: category ? cleanText(category) : undefined,
    };
  }

  function parseDjinni() {
    const pathname = window.location.pathname;
    const isCandidatePage =
      /\/q\//i.test(pathname) ||
      /\/developers\//i.test(pathname) ||
      /\/candidates\//i.test(pathname) ||
      /\/my\/inbox\//i.test(pathname) ||
      /\/my\/inbox/i.test(pathname);

    if (!isCandidatePage && !document.querySelector("h1")) {
      return {
        error: "Open a Djinni candidate profile (/q/...) or inbox thread.",
      };
    }

    const isInbox = /\/my\/inbox/i.test(pathname);

    const fullName = pickText([
      "h1.profile-header-name",
      ".candidate-header h1",
      ".profile-page h1",
      ".thread-header h1",
      ".inbox-thread-header h1",
      "[class*='candidate'] h1",
      "main h1",
      "h1",
    ]);

    const position = pickText([
      ".profile-header-role",
      ".profile-header-position",
      ".candidate-header .position",
      ".profile-page .position",
      ".thread-header .position",
      "[class*='position']",
      ".text-muted",
    ]);

    const location = pickText([
      ".profile-header-location",
      ".candidate-location",
      "[class*='location']",
      ".profile-details .location",
    ]);

    const summary = pickText([
      ".profile-summary",
      ".candidate-summary",
      "[data-testid='profile-summary']",
      ".profile-page .card-body",
      "section.profile-about",
      ".inbox-message .message-body",
      ".thread-messages .message",
    ]);

    const meta = parseDjinniMetaFromText();

    // Open contacts block (recruiter-visible)
    const contactRoot =
      document.querySelector(
        ".profile-contacts, .candidate-contacts, [class*='contact'], .thread-candidate-info",
      ) ?? document;

    const links = collectLinks([
      'a[href*="linkedin.com"]',
      'a[href*="github.com"]',
      'a[href*="t.me/"]',
      'a[href*="djinni.co/q/"]',
      ".profile-contacts a[href^='http']",
      "a[download]",
      'a[href*="/cv/"]',
      'a[href*="resume"]',
    ]);

    return buildCandidate({
      source: "Djinni",
      applicationSource: "DJINNI",
      fullName: fullName || (isInbox ? pickText([".thread-title", ".inbox-title"]) : undefined),
      position,
      location,
      email: findEmail(),
      phone: findPhone(contactRoot),
      telegram: findTelegram(),
      links,
      summary,
      avatarUrl: findProfileImage([".profile-header img", ".candidate-avatar img"]),
      ...meta,
    });
  }

  function parseWorkUaSalary() {
    return (
      labeledValue(["зарплата", "бажана зарплата", "salary"]) ||
      pickText([
        ".card-body .salary",
        "[class*='salary']",
        "h2 + p",
      ]) ||
      ((document.body?.innerText ?? "").match(
        /[\d\s]{3,9}\s?(?:грн|uah|usd|\$|€)/i,
      ) ?? [])[0]
    );
  }

  function parseWorkUa() {
    const pathname = window.location.pathname;
    const isResume =
      /\/resumes?\//i.test(pathname) ||
      /\/employer\/.*resume/i.test(pathname) ||
      /\/employer\//i.test(pathname);

    if (!isResume && !document.querySelector("h1")) {
      return {
        error: "Open a Work.ua resume (/resumes/...) or employer candidate page.",
      };
    }

    const fullName =
      pickText([
        "h1#resume-name",
        "h1.resume-name",
        ".card h1",
        "h1",
      ]) ||
      cleanPersonName(
        document.title.replace(/\s*[—\-|].*Work\.ua.*$/i, "").trim(),
      );

    const position = pickText([
      "h2#resume-position",
      "h2.resume-position",
      "h1 + h2",
      ".card h2",
      "h2",
    ]);

    const location =
      labeledValue(["місто", "місто проживання", "city", "location"]) ||
      pickText([
        "[class*='location']",
        ".glyphicon-map-marker",
        ".card-body dd",
      ]);

    const experience =
      labeledValue(["досвід роботи", "досвід", "experience"]) ||
      pickText(["#experience", ".experience", "[class*='experience']"]);

    const salary = parseWorkUaSalary();

    const summary = pickText([
      "#resume-description",
      ".resume-description",
      ".card-text",
      "article",
      "main .card .card-body",
    ]);

    const resumeLinks = [];
    const fileLinks = document.querySelectorAll(
      'a[href*="/resumes/"], a[href*="download"], a[download], a[href*=".pdf"], a[href*="file"]',
    );
    for (const link of fileLinks) {
      const href = link.getAttribute("href");
      if (!href) continue;
      try {
        const absolute = new URL(href, window.location.href).toString();
        const label = cleanText(link.textContent) || "Resume";
        if (/download|pdf|file|завантаж|перегляд|view|резюме/i.test(`${label} ${href}`)) {
          resumeLinks.push(absolute);
        }
      } catch {
        // ignore
      }
    }

    const contactRoot =
      document.querySelector(
        "#contacts, .contacts, [class*='contact'], .card-body",
      ) ?? document;

    return buildCandidate({
      source: "Work.ua",
      // No WORK_UA enum yet — CRM stores MANUAL; source badge/notes keep Work.ua.
      applicationSource: "MANUAL",
      fullName: isLikelyPersonName(fullName) ? cleanPersonName(fullName) : fullName,
      position: position ? cleanText(position.replace(/,\s*[\d\s]+(?:грн|uah|usd|\$).*$/i, "")) : undefined,
      location: location ? cleanText(location) : undefined,
      email: findEmail(),
      phone: findPhone(contactRoot),
      telegram: findTelegram(),
      links: uniqueStrings([...collectLinks(), ...resumeLinks]),
      summary,
      avatarUrl: findProfileImage([
        ".card img",
        "img[alt*='фото' i]",
        "img[alt*='photo' i]",
      ]),
      salary: salary ? cleanText(salary) : undefined,
      experience: experience ? cleanText(experience) : undefined,
    });
  }

  function scrapeCandidateFromPage() {
    const host = window.location.hostname.toLowerCase();

    if (host.includes("linkedin.com")) return parseLinkedIn();
    if (host.includes("djinni.co")) return parseDjinni();
    if (host.includes("work.ua")) return parseWorkUa();

    return {
      error: "Unsupported page. Open LinkedIn, Djinni, or Work.ua candidate profile.",
    };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "PR_SCRAPE_CANDIDATE") {
      try {
        sendResponse(scrapeCandidateFromPage());
      } catch (error) {
        sendResponse({
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return true;
    }
    return false;
  });

  // Expose for popup executeScript fallback
  window.__prScrapeCandidate = scrapeCandidateFromPage;
})();
