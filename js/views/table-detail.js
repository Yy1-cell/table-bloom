// Table detail sheet: facts, members, join / leave / cancel, host tools, midpoint suggestions, share, calendar, report.
import { esc, personName, qs, resizeImage, fmtDateLong, fmtWhen, fmtDayShort, fmtMoney, isPast, midpoint, haversineKm, mapsUrl, googleEmbedUrl, appleMapsUrl, isIOS, buildICS, downloadText } from "../util.js";
import { t } from "../i18n.js";
import { effectiveLoc } from "../location.js";
import { state, bus, cuisineOf } from "../state.js";
import { api } from "../api.js";
import { openSheet, closeSheet, toast, confirmDialog, placeSearchHTML, bindPlaceSearch, announce, tipHTML, sourcesHTML } from "../ui.js";
import { invitationUrl } from "../invitation.js";
import { pollDays, tally, bestSlots, answered, sameSlot } from "../time-poll.js";
import { publicLabel, startName, fuzz } from "../place-names.js";
import { googlePlacesSearch } from "../google-maps.js";
import { restaurantsForKeys, groupSuggestions } from "../geo.js";
import { mountMap } from "../maps.js";
import { INTENTIONS, PACES, REPORT_REASONS, FORMATS, FORMAT_QUERY, searchKeys, searchWord, cuisinesOf, communityOf } from "../data.js";
import { readyToMeetStrangers, openSafety } from "./safety.js";
import { menuGroups, menuItem } from "./menu-picker.js";
import { feelingSectionHTML, openFeelingForm } from "./feeling.js";
import { mealPickerHTML, wireChips, readChips, dietTagsHTML, allergyReminderHTML, tableDietSummaryHTML } from "./diet.js";
import { go, nameOf, showError, withBusy, seatsHTML, statusBadge, tableTitle, placeText, mapActionsHTML, occasionTag, menuTagsHTML, cuisineNames, tableEmoji } from "./common.js";

const ENDED_GRACE_MIN = 120;

export async function openTable(id, { onClose } = {}) {
  const sheet = openSheet({
    label: t("td.label"),
    className: "sheet-detail",
    html: `<div class="skeleton" style="height:220px"></div>`,
    onClose,
  });
  let tb = null;
  let dietPick = undefined; // undefined = untouched, array = chips changed but not saved yet
  let changingVenue = false; // true while re-choosing after a venue was already picked
  let startPick = undefined; // undefined = unchanged, null = cleared, object = chosen place
  let editingTime = false; // host is changing the date / time / note
  let schedChange = null; // { prev_starts_at, changed_at } after the host moved the time
  let removedList = []; // host only: people removed from this table (they can come back if the host lets them)
  let proposals = []; // friends table: places people have proposed; the host picks one
  let times = null; // friends table: who is free when ([{ user_id, slots }]); null = not shown
  let myPick = null; // my ticks before saving (Set of ms); null = what's saved
  let suggestions = null;
  let photos = [];
  let feelings = null; // post-meal check-ins (mine + what others at the table shared)
  let uploading = false;
  const startingPoints = () => (tb.members || [])
    .filter((m) => m.status === "joined" && m.start_lat != null && m.start_lng != null)
    .map((m) => ({ lat: Number(m.start_lat), lng: Number(m.start_lng) }))
    .filter((point) => Number.isFinite(point.lat) && Number.isFinite(point.lng));
  const startMembers = () => (tb.members || [])
    .filter((m) => m.status === "joined" && m.start_lat != null && m.start_lng != null)
    .map((m) => ({ name: personName(m.display_name), lat: Number(m.start_lat), lng: Number(m.start_lng) }))
    .filter((point) => Number.isFinite(point.lat) && Number.isFinite(point.lng));
  const cravings = () => [...new Set((tb.members || []).filter((m) => m.status === "joined" && m.cuisine).map((m) => m.cuisine))];
  // How many people want each thing, most wanted first: { japanese: 2, korean: 1 }.
  const cravingVotes = () => {
    const v = {};
    for (const m of tb.members || []) if (m.status === "joined" && m.cuisine) v[m.cuisine] = (v[m.cuisine] || 0) + 1;
    return v;
  };
  const cravingSummary = () => {
    const v = cravingVotes();
    const items = Object.entries(v).sort((a, b) => b[1] - a[1]).map(([k, n]) => {
      const it = menuItem(k);
      return it ? `${it.emoji} ${it.name}${n > 1 ? ` ×${n}` : ""}` : "";
    }).filter(Boolean);
    return items.length ? t("td.wants", { list: items.join(" · ") }) : t("td.wantsNone");
  };
  let suggestNames = [];
  let suggestKey = "";
  function restaurantCenter() {
    const points = startingPoints();
    if (points.length) return midpoint(points);
    const area = state.areas.find((a) => a.id === tb.area_id);
    const here = effectiveLoc();
    return {
      lat: Number(tb.meet_lat ?? tb.venue?.lat ?? area?.center_lat ?? here?.lat ?? 43.6532),
      lng: Number(tb.meet_lng ?? tb.venue?.lng ?? area?.center_lng ?? here?.lng ?? -79.3832),
    };
  }

  function nearbyMapsLink() {
    const center = restaurantCenter();
    const names = cuisinesOf(tb).map(searchWord).filter(Boolean).join(" ");
    const fm = (tb.formats || []).map(searchWord).filter(Boolean).join(" ");
    const name = `${[names, fm].filter(Boolean).join(" ")} restaurants near ${center.lat.toFixed(5)},${center.lng.toFixed(5)}`;
    return mapsUrl({ name });
  }

  async function reload() {
    try {
      tb = await api.getTable(id);
    } catch (e) {
      sheet.setHTML(`<h2>${esc(t("td.gone"))}</h2><p class="muted">${esc(t("err.not_found"))}</p><button class="btn primary" data-act="close">${esc(t("common.close"))}</button>`);
      return;
    }
    startPick = undefined;
    dietPick = undefined;
    changingVenue = false;
    editingTime = false;
    schedChange = await api.scheduleChange?.(id).catch(() => null) ?? null;
    removedList = tb.my_status === "host" ? (await api.listRemoved?.(id).catch(() => [])) || [] : [];
    proposals = tb.is_private && ["host", "joined"].includes(tb.my_status) ? (await api.listProposals?.(id).catch(() => [])) || [] : [];
    const pollOpen = tb.is_private && ["host", "joined"].includes(tb.my_status) && ["open", "full"].includes(tb.status) && !isPast(tb.starts_at);
    times = pollOpen ? (await api.listTimes?.(id).catch(() => null)) ?? null : null;
    myPick = null;
    draw();
  }

  function selectOptions(values, prefix, current) {
    return `<option value="">${esc(t("td.noPref"))}</option>` + values.map((v) => `<option value="${v}" ${current === v ? "selected" : ""}>${esc(t(prefix + v))}</option>`).join("");
  }

  // The "what I feel like eating" list: cuisines grouped by region, then the formats.
  function cravingOptions(current) {
    const opt = (slug, emoji, name) => `<option value="${esc(slug)}" ${current === slug ? "selected" : ""}>${esc(emoji)} ${esc(name)}</option>`;
    const groups = menuGroups()
      .map((x) => `<optgroup label="${esc(t("cg." + x.g))}">${x.leaves.map((cu) => opt(cu.slug, cu.emoji, nameOf(cu))).join("")}</optgroup>`)
      .join("");
    const fmts = `<optgroup label="${esc(t("mp.formats"))}">${FORMATS.map((f) => opt(f.slug, f.emoji, t("fm." + f.slug))).join("")}</optgroup>`;
    return groups + fmts;
  }

  function draw() {
    const c = cuisineOf(cuisinesOf(tb)[0]);
    const cn = cuisineNames(tb, { emoji: false });
    const me = tb.my_status;
    const isHost = me === "host";
    const isMember = me === "joined" || isHost;
    const ended = isPast(tb.starts_at, ENDED_GRACE_MIN);
    const started = isPast(tb.starts_at);
    const live = ["open", "full"].includes(tb.status);
    const mapLink = tb.venue || tb.meet_lat != null ? mapsUrl({ name: tb.venue?.name || tb.area_label, address: tb.venue?.address, lat: tb.venue?.lat ?? tb.meet_lat, lng: tb.venue?.lng ?? tb.meet_lng }) : null;
    const when = new Date(tb.starts_at);
    const timeStr = when.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });

    const members = tb.members || [];
    const guestsJoined = members.filter((m) => m.status === "joined");
    const mine = tb.my_membership;

    const html = [];
    html.push(`
      <div class="td-hero" aria-hidden="true"><span>${esc(tableEmoji(tb))}</span></div>
      <div class="row wrap-row" style="margin-bottom:6px">${statusBadge(tb)} ${tb.is_private ? `<span class="badge">🔒 ${esc(t("badge.private"))}</span>` : tb.join_mode === "instant" ? `<span class="badge">${esc(t("td.instant"))}</span>` : ""}</div>
      <h2>${esc(tableTitle(tb))}</h2>
      <div class="row" style="margin-bottom:6px"><span class="av lg" aria-hidden="true">${esc(tb.host?.avatar_emoji || "🍽️")}</span>
        <div><strong>${esc(t("card.hostedBy", { name: personName(tb.host?.display_name) }))}</strong>
        ${tb.host?.languages_spoken?.length ? `<div class="muted" style="font-size:14px">${esc(tb.host.languages_spoken.map((l) => t("lang." + l)).join(" · "))}</div>` : ""}</div></div>
      <ul class="facts">
        <li><span class="k" aria-hidden="true">🗓️</span><span><b>${esc(fmtDateLong(tb.starts_at))} · ${esc(timeStr)}</b>${isHost && live && !started && !editingTime ? ` <button type="button" class="btn sm ghost" data-act="edit-time">✏️ ${esc(t("td.editTime"))}</button>` : ""}
          ${changedLine()}</span></li>
        ${editingTime ? `<li class="edit-time"><span class="k" aria-hidden="true">✏️</span><span class="stack" style="flex:1">${editTimeHTML()}</span></li>` : ""}
        ${(!tb.is_private || isMember) && (tb.venue || tb.area_label) ? `<li><span class="k" aria-hidden="true">📍</span><span><b>${esc(placeText(tb))}</b>${tb.venue?.address ? `<br><small class="muted">${esc(tb.venue.address)}</small>` : ""} <button type="button" class="btn sm ghost" data-act="to-place">${esc(t("td2.route"))}</button></span></li>` : ""}
        <li><span class="k" aria-hidden="true">👥</span><span class="td-who">
          <span class="tc-avs">${guestsJoined.slice(0, 5).map((m) => `<span class="tc-av" title="${esc(personName(m.display_name))}">${esc(m.avatar_emoji || "🍽️")}</span>`).join("")}${guestsJoined.length > 5 ? `<span class="tc-av more">+${guestsJoined.length - 5}</span>` : ""}</span>
          <span>${esc(t("td2.seats", { n: tb.seats_taken, cap: tb.capacity }))} · ${esc(t("aud." + tb.audience))}</span></span></li>
        ${isHost && live && !ended ? `<li class="seat-edit"><span class="k" aria-hidden="true">➕</span><span class="seat-edit-row"><strong>${esc(t("td.seatsEdit"))}</strong>
          <span class="stepper" role="group" aria-label="${esc(t("td.seatsEdit"))}"><button type="button" data-act="cap" data-d="-1" aria-label="${esc(t("td.seatsLess"))}" ${tb.capacity <= Math.max(tb.is_private ? 2 : 3, tb.seats_taken) ? "disabled" : ""}>−</button><output aria-live="polite">${tb.capacity}</output><button type="button" data-act="cap" data-d="1" aria-label="${esc(t("td.seatsMore"))}" ${tb.capacity >= 12 ? "disabled" : ""}>＋</button></span></span></li>` : ""}
      </ul>
      ${(() => {
        const rows = [
          c ? `<li><span class="k" aria-hidden="true">${esc(c.emoji)}</span><span>${esc(cn)}</span></li>` : tb.is_private && cravingVotesAny() ? `<li><span class="k" aria-hidden="true">🍽️</span><span>${esc(cravingSummary())}</span></li>` : "",
          tb.formats?.length || tb.venue_type ? `<li><span class="k" aria-hidden="true">🍴</span><span class="tags" style="margin:0">${menuTagsHTML(tb)}</span></li>` : "",
          tb.budget_cents != null ? `<li><span class="k" aria-hidden="true">💵</span><span>${esc(t("card.perPerson", { price: fmtMoney(tb.budget_cents, tb.currency) }))}</span></li>` : "",
        ].join("");
        const tags = tb.tags?.length || tb.occasion ? `<div class="tags">${occasionTag(tb)}${(tb.tags || []).map((g) => `<span class="tag">${esc(t("tag." + g))}</span>`).join("")}</div>` : "";
        return rows || tb.note || tags ? `<details class="td-more"><summary>${esc(t("td2.more"))}</summary>${rows ? `<ul class="facts">${rows}</ul>` : ""}${tb.note ? `<p>${esc(tb.note)}</p>` : ""}${tags}</details>` : "";
      })()}
      ${(() => {
        const cm = !tb.is_private && communityOf(tb.community);
        return cm ? `<div class="notice com-note com-${cm.slug}"><span aria-hidden="true">${cm.emoji}</span> <strong>${esc(t("com." + cm.slug))}</strong><br><span>${esc(t("comFor." + cm.slug))}</span></div>` : "";
      })()}`);

    // ---- status messages & primary actions
    const act = [];
    if (tb.is_sample) {
      act.push(`<div class="notice">${esc(t("td.sample"))}</div><a class="btn primary block" href="#new">${esc(t("disc.host"))}</a>`);
    } else if (isHost) {
      if (tb.status === "cancelled") act.push(`<div class="notice bad">${esc(t("td.cancelled"))}</div>`);
      else if (ended) act.push(`<div class="notice">🌿 ${esc(t("td.over"))}</div>`);
      else {
        if (tb.pending_count > 0) act.push(`<div class="notice warn">${esc(t("td.pendingNotice", { n: tb.pending_count }))}</div>`);
        act.push(tipHTML(tb.is_private ? "friendsHost" : "host", `💡 ${esc(t(tb.is_private ? "tip.friendsHost" : "tip.host"))}`));
      }
    } else if (me === "joined") {
      act.push(`<div class="notice">${ended ? `🌿 ${esc(t("td.over"))}` : `✅ ${esc(t("td.youreIn"))}`}</div>`);
    } else if (me === "requested") {
      act.push(`<div class="notice warn">⏳ ${esc(t("td.requestSent"))}</div>`);
      act.push(tipHTML("requested", `💡 ${esc(t("tip.requested"))}`));
    } else if (me === "declined") {
      act.push(`<div class="notice bad">${esc(t("td.declined"))}</div>`);
    } else if (me === "removed") {
      act.push(`<div class="notice bad">${esc(t("td.removedYou"))}</div>`);
    } else if (me === "left" && live && !started) {
      act.push(`<div class="notice">👋 ${esc(t("td.youLeft"))}</div>`);
    } else if (tb.status === "cancelled") {
      act.push(`<div class="notice bad">${esc(t("td.cancelled"))}</div>`);
    } else if (tb.status === "full") {
      act.push(`<div class="notice">${esc(t("td.full"))}</div>`);
    } else if (started) {
      act.push(`<div class="notice">${esc(t("td.started"))}</div>`);
    }

    // Tables with new people: if the meal is within 3 hours and fewer than 3 people are in, nobody has to go alone with a stranger.
    const soon = !started && new Date(tb.starts_at) - Date.now() < 3 * 3600e3;
    if (!tb.is_private && !tb.is_sample && live && soon && tb.seats_taken < 3 && (me === "joined" || isHost)) {
      act.push(`<div class="notice warn">🛡️ ${esc(t(isHost ? "td.fewPeopleHost" : "td.fewPeople", { n: tb.seats_taken }))}</div>`);
    }

    // You can come back after leaving (not after being removed: the host has to let you back).
    const canJoin = !tb.is_sample && (!me || me === "left") && tb.status === "open" && !started;
    const showDetails = !ended && (canJoin || me === "requested" || me === "joined" || (isHost && live));
    if (showDetails) {
      const label = canJoin ? t("td.shareMore") : t("td.myDetails");
      // Once the restaurant is chosen, what you feel like eating no longer matters; where you start from stays (directions, distances).
      const placeOpen = !tb.venue;
      const withNew = tb.audience !== "friends";
      act.push(`
        <details class="more" id="my-details" ${(canJoin && !tb.is_private) || isHost ? "" : "open"}>
          <summary>${esc(label)}${canJoin ? "" : ` <span class="muted">(${esc(t("common.optional"))})</span>`}</summary>
          ${`<p class="hint" style="margin-top:0">${esc(tb.is_private ? t("td.privacyPrivate") : t("td.privacy"))}</p>
          ${(() => {
            const ps = placeSearchHTML({ label: t("td.startPoint"), placeholder: t("td.startPlaceholder"), hint: t("td.startHint") });
            draw._psId = ps.id;
            return ps.html;
          })()}
          ${mine?.start_label && startPick === undefined ? `<p class="hint" data-start-current>${esc(t("td.currentStart", { name: startName(mine.start_label, { lat: mine.start_lat, lng: mine.start_lng }) }))}</p>` : ""}`}
          <div class="field"><span class="lbl">${esc(t("diet.title"))}</span>${mealPickerHTML(dietPick ?? (mine ? mine.diet_tags || [] : state.me?.dietary_tags || []), state.me?.dietary_tags || [])}
            <details class="diet-more" ${mine?.diet_note ? "open" : ""}><summary>＋ ${esc(t("diet.note"))}</summary>
              <input id="d-diet-note" type="text" maxlength="200" aria-label="${esc(t("diet.note"))}" placeholder="${esc(t("diet.notePh"))}" value="${esc(mine?.diet_note || "")}" style="margin-top:8px"></details>
            <p class="hint" style="margin:4px 0 0">🔒 ${esc(t("diet.private"))}</p></div>
          ${placeOpen ? `<div class="field"><label for="d-craving">${esc(t("td.craving"))}</label><select id="d-craving"><option value="">${esc(t("td.noPref"))}</option>${cravingOptions(mine?.cuisine)}</select></div>` : ""}
          ${withNew ? `<details class="diet-more" ${mine?.intention || mine?.pace ? "open" : ""}><summary>💬 ${esc(t("td.chatPrefs"))}</summary>
            <div class="field" style="margin-top:8px"><label for="d-int">${esc(t("td.intention"))}</label><select id="d-int">${selectOptions(INTENTIONS, "int.", mine?.intention)}</select></div>
            <div class="field" style="margin-bottom:0"><label for="d-pace">${esc(t("td.pace"))}</label><select id="d-pace">${selectOptions(PACES, "pace.", mine?.pace)}</select></div>
          </details>` : ""}
        </details>`);
    }
    if (canJoin && !tb.is_private && tb.community === "women") {
      act.push(`<div class="notice com-note com-women"><label class="row" style="align-items:flex-start;margin:0"><input type="checkbox" id="w-ok" style="width:22px;height:22px;margin-top:2px;accent-color:var(--green-700)"> <span><strong>${esc(t("com.womenConfirm"))}</strong><br><small>${esc(t("com.womenWarn"))}</small></span></label></div>`);
    }
    if (canJoin) {
      act.push(`<button type="button" class="btn primary block" data-act="join">${esc(me === "left" ? t("td.rejoin") : tb.join_mode === "instant" ? t("td.joinNow") : t("td.requestJoin"))}</button>
        <p class="hint center">${esc(tb.join_mode === "instant" ? t("td.instantHint") : t("td.requestHint"))}</p>`);
    }
    if (showDetails && (me === "requested" || me === "joined" || (isHost && live))) {
      act.push(`<button type="button" class="btn block" data-act="save-details" style="margin-top:8px">${esc(t("td.saveDetails"))}</button>`);
    }
    if (me === "requested") act.push(`<button type="button" class="btn block danger-ghost" data-act="leave">${esc(t("td.withdraw"))}</button>`);
    if (me === "joined" && !ended) act.push(`<button type="button" class="btn block danger-ghost" data-act="leave">${esc(t("td.leave"))}</button>`);
    html.push(`<div class="section stack">${act.join("")}</div>`);

    if (tb.is_private && !tb.is_sample) {
      if (isMember && live && !ended) {
        const url = invitationUrl(tb, tableTitle(tb), { demo: api.mode === "demo" });
        html.push(`<div class="section stack"><div class="notice">🔒 ${esc(t("td.privateIntro"))}</div>
          <label class="lbl" for="pv-url">${esc(t("invite.link"))}</label>
          <input id="pv-url" type="url" readonly value="${esc(url)}">
          <button type="button" class="btn sm" data-act="copy-private" data-url="${esc(url)}">${esc(t("invite.copy"))}</button></div>`);
      } else if (!isMember && live) {
        html.push(`<div class="section"><div class="notice">🔒 ${esc(t("td.privateGuest"))}</div></div>`);
      }
    }

    // ---- members
    const visibleMembers = members.filter((m) => m.status === "joined" || (isHost && m.status === "requested"));
    if (visibleMembers.length) {
      // Before joining you see who's coming (name and emoji) only: starting points and food needs are for the people at the table
      // (a friends link can be forwarded).
      const seeDetails = isMember || me === "requested";
      const summary = seeDetails ? tableDietSummaryHTML(visibleMembers.filter((m) => m.status === "joined").map((m) => m.diet_tags)) : "";
      html.push(`<div class="section"><h3>${esc(t("td.who"))}</h3>${summary}<ul class="members">${visibleMembers
        .map((m) => {
          const isMe = m.user_id === state.session?.userId;
          const req = m.status === "requested";
          return `<li data-uid="${esc(m.user_id)}">
            <span class="av" aria-hidden="true">${esc(m.avatar_emoji)}</span>
            <span class="who"><strong>${esc(personName(m.display_name))}</strong>${m.role === "host" ? ` <span class="badge ok">${esc(t("td.hostTag"))}</span>` : ""}${isMe ? ` <span class="muted">(${esc(t("td.you"))})</span>` : ""}
              ${seeDetails && tb.is_private && m.start_label ? `<small>📍 ${esc(startName(m.start_label, { lat: m.start_lat, lng: m.start_lng }))}</small>` : ""}
              ${seeDetails && tb.is_private && m.status === "joined" && !m.start_label && !isMe ? `<small class="muted">📍 ${esc(t("td.noStartYet"))}</small>` : ""}
              ${seeDetails ? dietTagsHTML(m.diet_tags, m.diet_note) : ""}
              ${seeDetails && !tb.venue && m.cuisine && menuItem(m.cuisine) ? `<small>${esc(menuItem(m.cuisine).emoji)} ${esc(menuItem(m.cuisine).name)}</small>` : ""}
              ${isHost && m.no_show_count > 0 ? `<small>⚠️ ${esc(t("td.noShows", { n: m.no_show_count }))}</small>` : ""}</span>
            ${req ? `<button type="button" class="btn sm primary" data-act="accept" data-uid="${esc(m.user_id)}">${esc(t("td.accept"))}</button><button type="button" class="btn sm" data-act="decline" data-uid="${esc(m.user_id)}">${esc(t("td.decline"))}</button>` : ""}
            ${isHost && !req && m.role !== "host" ? `<button type="button" class="btn sm ghost" data-act="remove" data-uid="${esc(m.user_id)}" data-name="${esc(m.display_name)}">${esc(t("td.remove"))}</button>${started ? `<button type="button" class="btn sm ghost" data-act="noshow" data-uid="${esc(m.user_id)}" data-name="${esc(m.display_name)}">${esc(t("td.noShow"))}</button>` : ""}` : ""}
            ${!isMe && m.role !== "host" && !tb.is_sample ? `<button type="button" class="btn sm ghost" data-act="report-user" data-uid="${esc(m.user_id)}" data-name="${esc(m.display_name)}" aria-label="${esc(t("td.reportUser", { name: m.display_name }))}">⚑</button>` : ""}
          </li>`;
        })
        .join("")}</ul></div>`);
    }

    if (isHost && live && !ended && removedList.length) {
      html.push(`<div class="section"><h3>${esc(t("td.removedTitle"))}</h3><p class="hint" style="margin-top:0">${esc(t("td.removedHint"))}</p><ul class="members">${removedList
        .map((m) => `<li><span class="av" aria-hidden="true">${esc(m.avatar_emoji || "🍽️")}</span><span class="who"><strong>${esc(personName(m.display_name))}</strong></span>
          <button type="button" class="btn sm" data-act="allow-back" data-uid="${esc(m.user_id)}" data-name="${esc(personName(m.display_name))}">${esc(t("td.allowBack"))}</button></li>`)
        .join("")}</ul></div>`);
    }

    // ---- photos
    if (isMember && started && !tb.is_sample) html.push(`<div class="section" id="photo-section">${photosHTML()}</div>`);

    // ---- how the meal felt (after the meal, members only)
    if (isMember && started && !tb.is_sample) html.push(`<div class="section" id="feel-section">${feelingSectionHTML(feelings)}</div>`);

    // ---- when is everyone free? (friends tables, before the meal)
    if (tb.is_private && isMember && live && !started && Array.isArray(times)) {
      html.push(`<div class="section time-poll" id="tp-section">${timesHTML()}</div>`);
    }

    // ---- venue / midpoint
    if ((isHost || (tb.is_private && isMember)) && live) {
      const withStart = startingPoints();
      const choosing = !tb.venue || changingVenue;
      const reminder = allergyReminderHTML(visibleMembers.map((m) => ({ name: m.user_id === state.session?.userId ? t("td.you") : personName(m.display_name), tags: m.diet_tags })));
      if (tb.is_private) {
        html.push(`<div class="section"><h3>${esc(t("td.sharedMap"))}</h3><div class="gmap-frame group-map" id="shared-map" role="region" aria-label="${esc(t("td.sharedMap"))}"></div>
          <p class="hint" style="margin:6px 0 0">${esc(t("td.mapLegend"))}</p>${missingStartsHTML()}<div id="pick-card"></div></div>`);
      }
      if (tb.is_private && proposals.length) html.push(proposalsHTML(isHost));
      if (!choosing) {
        html.push(placeBlockHTML({ canChange: isHost || tb.is_private, reminder }));
      } else {
        html.push(`<div class="section"><h3>${esc(t("td.findSpot"))}</h3>
        ${reminder}
        <p class="muted">${esc(withStart.length ? t("td.midpointHint", { n: withStart.length }) : t("td.noStarts"))}</p>
        ${tb.is_private ? `<p class="notice" style="margin:6px 0" id="wants-line">🍽️ ${esc(cravingSummary())}</p>` : ""}
        <div class="row wrap-row"><button type="button" class="btn" data-act="suggest">${esc(t("td.suggest"))}</button>
          <a class="btn" target="_blank" rel="noopener" href="${esc(nearbyMapsLink())}">${esc(t("td.googleNearby"))}</a></div>
        <ul class="suggest" id="suggest-list" aria-live="polite">${suggestions ? suggestHTML(suggestions) : ""}</ul>${sourcesHTML()}
        <div style="margin-top:12px">${(() => {
          const ps = placeSearchHTML({ label: t("td.setVenue"), placeholder: t("td.venuePlaceholder"), hint: t("td.venueHint") });
          draw._vId = ps.id;
          return ps.html;
        })()}<button type="button" class="btn sm" data-act="set-venue" disabled id="venue-save">${esc(t(tb.my_status === "host" ? "td.saveVenue" : "td.propose"))}</button>${changingVenue ? ` <button type="button" class="btn sm ghost" data-act="keep-venue">${esc(t("td.keepVenue"))}</button>` : ""}</div>
      </div>`);
      }
    } else if (tb.venue || tb.area_label || tb.meet_lat != null) {
      // Everyone else: where it is (a friends table only shows its place to the people at it).
      if (!tb.is_private || isMember) html.push(placeBlockHTML({ canChange: false, reminder: "" }));
      if (me === "joined" && mine?.start_lat != null && tb.meet_lat != null && !tb.venue) {
        const km = haversineKm({ lat: mine.start_lat, lng: mine.start_lng }, { lat: tb.meet_lat, lng: tb.meet_lng });
        html.push(`<p class="muted">🚶 ${esc(t("td.fromYou", { km: km < 10 ? km.toFixed(1) : Math.round(km) }))}</p>`);
      }
    }

    // ---- footer actions
    const foot = [];
    if (!tb.is_sample && (isMember || me === "requested")) foot.push(`<button type="button" class="btn sm" data-act="safety">🛡️ ${esc(t("sf.btn"))}</button>`);
    if (isMember && live) foot.push(`<button type="button" class="btn sm" data-act="ics">📅 ${esc(t("td.calendar"))}</button>`);
    foot.push(`<button type="button" class="btn sm" data-act="share">🔗 ${esc(t("td.share"))}</button>`);
    if (isMember && ended && !tb.is_sample) foot.push(`<button type="button" class="btn sm primary" data-act="reflect">✍️ ${esc(t("td.reflect"))}</button>`);
    if (api.mode === "demo" && isMember && live && !ended && !tb.is_sample) foot.push(`<button type="button" class="btn sm" data-act="ff" style="border-style:dashed">🧪 ${esc(t("td.demoFF"))}</button>`);
    if (!isHost && !tb.is_sample && tb.host_id) foot.push(`<button type="button" class="btn sm ghost" data-act="report-host">⚑ ${esc(t("td.reportHost"))}</button>`);
    if (isHost && live) foot.push(`<button type="button" class="btn sm danger-ghost" data-act="cancel">${esc(t("td.cancelTable"))}</button>`);
    html.push(`<div class="section row wrap-row">${foot.join("")}</div><div id="share-link" hidden></div>`);

    sheet.setHTML(html.join(""));
    mountSharedMap();
    paintPick();
    wirePlaceSearches();
    if (isMember && started && !tb.is_sample) loadPhotos();
    if (isMember && started && !tb.is_sample) loadFeelings();
    autoSuggest();
  }

  async function loadFeelings() {
    try {
      feelings = await api.getFeelings(tb.id);
    } catch (e) {
      feelings = { mine: null, others: [], waiting: 0, peers: {} };
      console.warn(e);
    }
    const box = qs("#feel-section", sheet.body);
    if (!sheet.closed && box) box.innerHTML = feelingSectionHTML(feelings);
  }

  function photosHTML() {
    const grid = photos.length
      ? `<div class="photo-grid">${photos.map((p, i) => `<button type="button" class="ph" data-act="open-photo" data-i="${i}" aria-label="${esc(t("td.photoBy", { name: p.display_name }))}"><img src="${esc(p.url)}" alt="" loading="lazy"></button>`).join("")}</div>`
      : `<p class="muted">${esc(t("td.noPhotos"))}</p>`;
    return `<h3>📷 ${esc(t("td.photos"))}</h3><p class="hint" style="margin:0 0 10px">${esc(t("td.photosHint"))}</p>${grid}
      <div style="margin-top:10px"><button type="button" class="btn sm" data-act="add-photo" ${uploading || photos.length >= 12 ? "disabled" : ""}>＋ ${esc(t("td.addPhotos"))}</button>
      <input id="ph-input" type="file" accept="image/*" multiple hidden></div>`;
  }

  async function loadPhotos() {
    const box = qs("#photo-section", sheet.body);
    if (!box) return;
    try {
      photos = await api.listPhotos(tb.id);
    } catch (e) {
      photos = [];
      console.warn(e);
    }
    if (!sheet.closed && qs("#photo-section", sheet.body)) qs("#photo-section", sheet.body).innerHTML = photosHTML();
  }

  async function uploadFiles(files) {
    const list = [...files].slice(0, Math.max(0, 12 - photos.length));
    if (!list.length) return toast(t("err.too_many_photos"), { kind: "error" });
    uploading = true;
    let done = 0;
    for (const [i, f] of list.entries()) {
      const btn = qs('[data-act="add-photo"]', sheet.body);
      if (btn) {
        btn.disabled = true;
        btn.textContent = t("td.uploading", { i: i + 1, n: list.length });
      }
      try {
        const blob = await resizeImage(f, { max: api.mode === "demo" ? 1000 : 1280, quality: api.mode === "demo" ? 0.7 : 0.78 });
        await api.addPhoto(tb.id, blob);
        done++;
      } catch (e) {
        showError(e);
        if (["storage_full", "too_many_photos"].includes(e.code)) break;
      }
    }
    uploading = false;
    if (done) {
      toast(t("td.photoAdded", { n: done }));
      announce(t("td.photoAdded", { n: done }));
    }
    if (!sheet.closed) await loadPhotos();
  }

  function openPhoto(i) {
    const p = photos[i];
    if (!p) return;
    const before = document.activeElement;
    const el = document.createElement("div");
    el.className = "dialog-backdrop lightbox";
    el.innerHTML = `<div class="dialog" role="dialog" aria-modal="true" aria-label="${esc(t("td.photoBy", { name: p.display_name }))}">
      <img src="${esc(p.url)}" alt="${esc(t("td.photoBy", { name: p.display_name }))}">
      <div class="row" style="margin-top:10px"><span class="av" aria-hidden="true">${esc(p.avatar_emoji)}</span><span class="who">${esc(p.display_name)}</span><span class="spacer"></span>
        ${p.mine ? `<button type="button" class="btn sm danger-ghost" data-del>${esc(t("common.delete"))}</button>` : ""}<button type="button" class="btn sm" data-x>${esc(t("common.close"))}</button></div></div>`;
    const done = () => (el.remove(), before?.focus?.({ preventScroll: true }));
    el.addEventListener("click", (e) => e.target === el && done());
    el.addEventListener("keydown", (e) => e.key === "Escape" && (e.stopPropagation(), done()));
    qs("[data-x]", el).addEventListener("click", done);
    qs("[data-del]", el)?.addEventListener("click", async () => {
      const ok = await confirmDialog({ title: t("td.deletePhotoQ"), body: t("td.deletePhotoBody"), confirmLabel: t("common.delete"), danger: true });
      if (!ok) return;
      try {
        await api.deletePhoto(p.id);
        done();
        toast(t("td.photoDeleted"));
        await loadPhotos();
      } catch (e) {
        showError(e);
      }
    });
    document.body.appendChild(el);
    qs("[data-x]", el).focus();
  }

  function paintSuggest() {
    const box = !sheet.closed && qs("#suggest-list", sheet.body);
    if (box) box.innerHTML = suggestHTML(suggestions);
    groupMap?.update(mapData());
    paintPick();
  }

  // The place that was tapped on the map or in the list: shows its Google Maps card (ratings, photos, hours) under the map.
  let picked = -1;
  function choose(i) {
    picked = i;
    groupMap?.select(i);
    paintPick();
    qs("#pick-card", sheet.body)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  // "⏰ Time changed: Mon 23 Nov 19:30 → now 20:00" for a couple of weeks after the host moves it.
  function changedLine() {
    const c = schedChange;
    if (!c?.prev_starts_at || !c.changed_at || Date.now() - new Date(c.changed_at) > 14 * 864e5) return "";
    const f = (iso) => `${fmtDateLong(iso)} · ${new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false })}`;
    return `<br><span class="time-changed">⏰ ${esc(t("td.timeChanged", { from: f(c.prev_starts_at) }))}</span>`;
  }
  function editTimeHTML() {
    const d = new Date(tb.starts_at);
    const pad = (n) => String(n).padStart(2, "0");
    const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const today = new Date();
    const min = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
    return `<div class="row wrap-row" style="align-items:flex-end">
        <div class="field" style="flex:1;min-width:140px;margin:0"><label for="et-date">${esc(t("cr.date"))}</label><input id="et-date" type="date" min="${min}" value="${date}"></div>
        <div class="field" style="flex:1;min-width:110px;margin:0"><label for="et-time">${esc(t("cr.time"))}</label><input id="et-time" type="time" value="${time}"></div></div>
      <div class="field" style="margin:0"><label for="et-note">${esc(t("cr.note"))}</label><textarea id="et-note" maxlength="280" placeholder="${esc(t("cr.notePh"))}">${esc(tb.note || "")}</textarea></div>
      <p class="hint" style="margin:0">${esc(t("td.editTimeHint"))}</p>
      <div class="row wrap-row"><button type="button" class="btn sm primary" data-act="save-time">${esc(t("td.saveTime"))}</button><button type="button" class="btn sm ghost" data-act="cancel-time">${esc(t("common.cancel"))}</button></div>`;
  }

  // The place, all in one block: name, address, then ratings & how to get there (from my starting point if I gave one).
  function placeBlockHTML({ canChange, reminder }) {
    const mine = tb.my_membership;
    const where = { name: tb.venue?.name || tb.area_label, address: tb.venue?.address, lat: tb.venue?.lat ?? tb.meet_lat, lng: tb.venue?.lng ?? tb.meet_lng };
    const hasPoint = where.lat != null || where.name;
    return `<div class="section place-block"><h3>${tb.venue ? `✅ ${esc(t("td.chosenVenue"))}` : `📍 ${esc(t("td.where"))}`}</h3>
      <p style="margin:0 0 8px"><strong>${esc(placeText(tb))}</strong>${tb.venue?.address ? `<br><span class="muted">${esc(tb.venue.address)}</span>` : ""}</p>
      ${hasPoint ? mapActionsHTML(where, { origin: mine?.start_lat != null ? { lat: Number(mine.start_lat), lng: Number(mine.start_lng) } : undefined, originName: mine?.start_lat != null ? startName(mine.start_label || "", { lat: mine.start_lat, lng: mine.start_lng }) : "" }) : ""}
      ${reminder || ""}
      ${canChange && tb.venue ? `<button type="button" class="btn sm" data-act="change-venue" style="margin-top:8px">${esc(t(tb.my_status === "host" ? "td.changeVenue" : "td.suggestOther"))}</button>` : ""}</div>`;
  }
  // "When is everyone free?": tick the meal times that work; the time most people can make comes first.
  function savedMine() {
    const me = state.session?.userId;
    return new Set(((times || []).find((v) => v.user_id === me)?.slots || []).map((x) => new Date(x).getTime()));
  }
  function timesHTML() {
    const me = state.session?.userId;
    const isHost = tb.my_status === "host";
    const mine = myPick ?? savedMine();
    // Count my unsaved ticks too, so the grid and the best time update as I tap.
    const votes = (times || []).map((v) => (v.user_id === me ? { ...v, slots: [...mine].map((k) => new Date(k).toISOString()) } : v));
    const counts = tally(votes);
    const total = votes.length;
    const dirty = myPick != null && (myPick.size !== savedMine().size || [...myPick].some((k) => !savedMine().has(k)));
    const rows = pollDays().map((d) => `<div class="tp-row"><span class="tp-day">${esc(fmtDayShort(d.day, t))}</span>${d.slots
      .map((s) => {
        const k = new Date(s.iso).getTime();
        const n = (counts.get(k) || []).length;
        const on = mine.has(k);
        const label = `${fmtDayShort(d.day, t)}, ${t("tp." + s.key)}`;
        return `<button type="button" class="tp-cell${on ? " on" : ""}" data-act="tp-toggle" data-k="${k}" aria-pressed="${on}" aria-label="${esc(label)}" ${s.past ? "disabled" : ""}>
          <span>${esc(t("tp." + s.key))}</span>${n ? `<small>${esc(t("tp.count", { k: n, n: total }))}</small>` : ""}</button>`;
      })
      .join("")}</div>`).join("");
    const best = bestSlots(votes)[0];
    const bestHTML = best
      ? `<div class="tp-best"><div><strong>${esc(t("tp.best", { when: fmtWhen(best.iso, t) }))}</strong><small>${esc(t("tp.bestN", { k: best.n, n: total }))}</small></div>
          ${sameSlot(best.iso, tb.starts_at) ? `<span class="tp-now">✓ ${esc(t("tp.isNow"))}</span>`
            : isHost ? `<button type="button" class="btn sm primary" data-act="tp-use" data-iso="${esc(best.iso)}">${esc(t("tp.use"))}</button>` : ""}</div>`
      : `<p class="muted" style="margin:0">${esc(t("tp.none"))}</p>`;
    return `<h3>🗓️ ${esc(t("tp.title"))}</h3>
      <p class="hint" style="margin-top:0">${esc(t("tp.hint"))}</p>
      <div class="tp-grid" role="group" aria-label="${esc(t("tp.title"))}">${rows}</div>
      <p class="hint tp-answered">${esc(t("tp.answered", { a: answered(votes), n: total }))}${isHost ? "" : ` · ${esc(t("tp.guest"))}`}</p>
      ${dirty ? `<button type="button" class="btn primary block" data-act="tp-save">${esc(t("tp.save"))}</button>` : ""}
      ${bestHTML}`;
  }
  function paintTimes() {
    const box = !sheet.closed && qs("#tp-section", sheet.body);
    if (box) box.innerHTML = timesHTML();
  }

  // "Places people proposed": everyone at a friends table sees them; only the host has "Let's eat here!".
  function proposalsHTML(isHost) {
    const me = state.session?.userId;
    return `<div class="section"><h3>🙋 ${esc(t("td.proposals"))}</h3><p class="hint" style="margin-top:0">${esc(t(isHost ? "td.proposalsHost" : "td.proposalsGuest"))}</p>
      <ul class="suggest">${proposals.map((p, i) => `<li><span class="who"><strong>${esc(p.venue?.name || "")}</strong>
          <small>${esc(t("td.proposedBy", { name: p.user_id === me ? t("td.you") : personName(p.display_name) }))}${p.venue?.address ? ` · ${esc(p.venue.address)}` : ""}</small></span>
          ${isHost ? `<button type="button" class="btn sm primary" data-act="take-proposal" data-i="${i}">${esc(t("td.useVenue"))}</button>` : ""}
          ${p.user_id === me ? `<button type="button" class="btn sm ghost" data-act="withdraw-proposal">${esc(t("td.withdrawProposal"))}</button>` : ""}</li>`).join("")}</ul></div>`;
  }
  const cravingVotesAny = () => (tb.members || []).some((m) => m.status === "joined" && m.cuisine);

  function paintPick() {
    const box = !sheet.closed && qs("#pick-card", sheet.body);
    if (!box) return;
    const list = Array.isArray(suggestions) ? suggestions : [];
    const r = list[picked];
    if (!r) {
      box.innerHTML = list.length ? `<p class="hint" style="margin:6px 0 0">${esc(t("td.pickHint"))}</p>` : "";
      return;
    }
    const q = [r.name, r.address].filter(Boolean).join(", ");
    const dist = r.dists ? r.dists.map((d, k) => `${suggestNames[k] || ""} ${d < 10 ? d.toFixed(1) : Math.round(d)} km`.trim()).join(" · ") : "";
    box.innerHTML = `<div class="pick-card">
      <div class="pick-head"><strong>${picked + 1}. ${esc(r.name)}</strong><small class="muted">${esc([r.address, dist].filter(Boolean).join(" · "))}</small></div>
      <div class="gmap-frame pick-frame"><iframe title="${esc(r.name)}" loading="lazy" referrerpolicy="no-referrer-when-downgrade" allowfullscreen src="${esc(googleEmbedUrl(q, 16, r))}"></iframe></div>
      <div class="row wrap-row"><a class="btn sm" target="_blank" rel="noopener" href="${esc(mapsUrl(r))}">${esc(t("td.openGoogle"))}</a>
        <button type="button" class="btn sm primary" data-act="use-venue" data-i="${picked}">${esc(t(tb.my_status === "host" ? "td.useVenue" : "td.propose"))}</button></div></div>`;
  }

  // ---- shared map (private friends tables): starting points, the middle, the chosen venue and the suggestions
  // Under the shared map: who hasn't said where they start from yet (they're not on the map, and the middle needs two).
  function missingStartsHTML() {
    const me = state.session?.userId;
    const joined = (tb.members || []).filter((m) => m.status === "joined");
    const mine = joined.find((m) => m.user_id === me);
    const others = joined.filter((m) => m.user_id !== me && m.start_lat == null).map((m) => personName(m.display_name));
    let out = "";
    if (mine && mine.start_lat == null) out += `<div class="notice" style="margin-top:8px">📍 ${esc(t("td.addYourStart"))} <button type="button" class="btn sm primary" data-act="add-start">${esc(t("td.addStartBtn"))}</button></div>`;
    if (others.length) out += `<p class="hint" style="margin:6px 0 0">⏳ ${esc(t("td.othersNoStart", { names: others.join(t("cr.listSep")) }))}</p>`;
    return out;
  }

  let groupMap = null;
  let mapSeq = 0;
  function mapData() {
    const exact = (tb.members || [])
      .filter((m) => m.status === "joined" && m.start_lat != null && m.start_lng != null && Number.isFinite(Number(m.start_lat)) && Number.isFinite(Number(m.start_lng)))
      .map((m) => ({ name: personName(m.display_name), avatar: m.avatar_emoji, lat: Number(m.start_lat), lng: Number(m.start_lng) }));
    // Markers are placed within ~200 m of each real starting point (no exact home on the map); the middle uses the real points.
    const people = exact.map((p) => ({ ...p, lat: fuzz(p.lat), lng: fuzz(p.lng) }));
    return {
      people,
      middle: exact.length > 1 ? midpoint(exact) : null,
      venue: tb.venue && tb.venue.lat != null ? { name: tb.venue.name, lat: Number(tb.venue.lat), lng: Number(tb.venue.lng) } : null,
      suggestions: Array.isArray(suggestions) && (!tb.venue || changingVenue) ? suggestions : [],
      onPick: choose,
      fallbackCenter: restaurantCenter(),
      labels: { middle: t("td.mapMiddle") },
    };
  }
  async function mountSharedMap() {
    groupMap?.destroy();
    groupMap = null;
    const box = !sheet.closed && qs("#shared-map", sheet.body);
    if (!box) return;
    const seq = ++mapSeq;
    const ctl = await mountMap(box, mapData());
    if (seq !== mapSeq || sheet.closed) return ctl?.destroy();
    if (!ctl) {
      // map library could not load (offline?): fall back to the plain Google view
      const q = tb.venue ? [tb.venue.name, tb.venue.address].filter(Boolean).join(" ") : `restaurants near ${restaurantCenter().lat.toFixed(5)},${restaurantCenter().lng.toFixed(5)}`;
      box.innerHTML = `<iframe title="${esc(t("map.googleView"))}" loading="lazy" referrerpolicy="no-referrer-when-downgrade" allowfullscreen src="${esc(googleEmbedUrl(q))}"></iframe>`;
      return;
    }
    groupMap = ctl;
  }

  async function runSuggest() {
    if (suggestions === "loading") return;
    suggestions = "loading";
    picked = -1;
    paintSuggest();
    try {
      if (tb.is_private) {
        const pts = startMembers();
        suggestNames = pts.map((p) => p.name);
        const votes = cravingVotes();
        const wanted = Object.keys(votes).sort((a, b) => votes[b] - votes[a]);
        suggestions = await groupSuggestions({
          points: pts.length ? pts : [restaurantCenter()],
          cuisines: wanted.length ? wanted : searchKeys(tb),
          votes: wanted.length > 1 ? votes : null,
          // Google's own places (as on the Map tab); each craving is one search, cached for an hour.
          google: (key, center, radiusKm) => {
            const word = searchWord(key);
            return googlePlacesSearch({ query: `${word ? word + " " : ""}restaurants`, center, radiusKm: Math.min(Math.max(radiusKm * 0.6, 4), 10) });
          },
        });
      } else {
        suggestions = (await restaurantsForKeys(restaurantCenter(), searchKeys(tb), { limit: 10 })).list;
      }
    } catch {
      suggestions = "error";
    }
    paintSuggest();
  }

  // At a private table everyone sees the same list, so refresh it whenever someone's start point or craving changes.
  function autoSuggest() {
    if (tb.venue && !changingVenue) return;
    if (!tb.is_private || !["joined", "host"].includes(tb.my_status) || !["open", "full"].includes(tb.status) || suggestions === "loading") return;
    const key = JSON.stringify([startMembers().map((p) => [p.lat, p.lng]), cravings()]);
    if (key === suggestKey) return;
    suggestKey = key;
    runSuggest();
  }

  function suggestHTML(list) {
    if (list === "loading") return `<li>${esc(t("ps.searching"))}</li>`;
    if (list === "error" || !list.length) {
      return `<li>${esc(t(list === "error" ? "td.suggestError" : "td.suggestNone"))}</li>`;
    }
    const shown = list.slice(0, 8);
    const more = list.length > shown.length ? `<li class="muted">${esc(t("td.moreOnMap", { n: list.length - shown.length }))}</li>` : "";
    return shown
      .map(
        (r, i) => `<li${i === picked ? ' class="chosen"' : ""}><span class="who" data-act="pick" data-i="${i}" tabindex="0" role="button" style="cursor:pointer"><strong>${i + 1}. ${esc(r.name)}</strong>${r.fitsAll ? ` <span class="tag">${esc(t("td.fitsAll"))}</span>` : r.fits?.length > 1 ? ` <span class="tag">${esc(t("td.fitsSome", { n: r.fitVotes }))}</span>` : ""}<small>${esc(r.address || r.cuisine || "")} · ${esc(r.dists ? r.dists.map((d, k) => `${suggestNames[k] || ""} ${d < 10 ? d.toFixed(1) : Math.round(d)} km`.trim()).join(" · ") : t("td.fromMiddle", { km: r.distKm.toFixed(1) }))}</small></span>
          <a class="btn sm ghost" href="${esc(mapsUrl(r))}" target="_blank" rel="noopener">⭐ ${esc(t("map.reviews"))}</a>
          <button type="button" class="btn sm" data-act="use-venue" data-i="${i}">${esc(t(tb.my_status === "host" ? "td.useVenue" : "td.propose"))}</button></li>`
      )
      .join("") + more;
  }

  let venuePick = null;
  function wirePlaceSearches() {
    const near = tb.meet_lat != null ? { lat: tb.meet_lat, lng: tb.meet_lng } : undefined;
    if (draw._psId && qs(`#${draw._psId}`, sheet.body)) {
      bindPlaceSearch(sheet.body, { id: draw._psId, near, onSelect: (p) => (startPick = p), onClear: () => (startPick = null) });
    }
    if (draw._vId && qs(`#${draw._vId}`, sheet.body)) {
      venuePick = null;
      bindPlaceSearch(sheet.body, {
        id: draw._vId,
        near: restaurantCenter(),
        restaurantsOnly: true,
        onSelect: (p) => {
          venuePick = p;
          qs("#venue-save", sheet.body).disabled = false;
        },
        onClear: () => {
          venuePick = null;
          const b = qs("#venue-save", sheet.body);
          if (b) b.disabled = true;
        },
      });
    }
    draw._psId = draw._vId = null;
  }

  function detailsPayload() {
    const mm = tb.my_membership || {};
    const val = (id, old) => { const el = qs(id, sheet.body); return el ? el.value || null : old ?? null; };
    const o = {
      intention: val("#d-int", mm.intention),
      pace: val("#d-pace", mm.pace),
      cuisine: val("#d-craving", mm.cuisine),
    };
    if (startPick) Object.assign(o, { start_label: publicLabel(startPick), start_lat: startPick.lat, start_lng: startPick.lng });
    else if (startPick === undefined && tb.my_membership) Object.assign(o, { start_label: tb.my_membership.start_label, start_lat: tb.my_membership.start_lat, start_lng: tb.my_membership.start_lng });
    return o;
  }

  async function saveDiet() {
    const box = qs("#diet-pick", sheet.body);
    if (!box) return;
    await api.setMyDiet(tb.id, readChips(box), qs("#d-diet-note", sheet.body)?.value || "");
  }

  async function mutate(btn, fn, okMsg) {
    try {
      await withBusy(btn, fn);
      if (okMsg) {
        toast(okMsg);
        announce(okMsg);
      }
      bus.emit("tables-changed");
    } catch (e) {
      showError(e);
    }
    if (!sheet.closed) await reload();
  }

  // Host: lock it in. Friends at a friends table: propose it; the host decides.
  async function chooseVenue(btn, v) {
    if (tb.my_status === "host") return confirmVenue(btn, v);
    changingVenue = false;
    await mutate(btn, () => api.proposeVenue(tb.id, v), t("td.proposed", { name: v.name }));
  }
  // Host locks in the restaurant: save it, then back to My tables (the page doesn't stay in "choosing" mode).
  async function confirmVenue(btn, v) {
    try {
      await withBusy(btn, () => api.setVenue(tb.id, v));
    } catch (e) {
      showError(e);
      return;
    }
    toast(t("td.venueConfirmed", { name: v.name }));
    announce(t("td.venueConfirmed", { name: v.name }));
    bus.emit("tables-changed");
    sheet.onClose = null;
    closeSheet({ silent: true });
    go("#mine");
  }

  sheet.body.addEventListener("change", (e) => {
    if (e.target.id === "ph-input" && e.target.files?.length) {
      const files = e.target.files;
      uploadFiles(files).then(() => (e.target.value = ""));
    }
  });

  wireChips(sheet.body);
  sheet.body.addEventListener("click", (e) => {
    if (e.target.closest("[data-diet],[data-diet-all]")) dietPick = readChips(qs("#diet-pick", sheet.body));
  });
  sheet.body.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-act]");
    if (!btn) return;
    const act = btn.dataset.act;
    const uidOf = btn.dataset.uid;
    switch (act) {
      case "close":
        sheet.close("button");
        break;
      case "tp-toggle": {
        const k = Number(btn.dataset.k);
        myPick = new Set(myPick ?? savedMine());
        myPick.has(k) ? myPick.delete(k) : myPick.add(k);
        paintTimes();
        qs(`#tp-section [data-k="${k}"]`, sheet.body)?.focus();
        break;
      }
      case "tp-save": {
        const picked = [...(myPick ?? savedMine())].map((k) => new Date(k).toISOString());
        await mutate(btn, () => api.setMyTimes(tb.id, picked), t("tp.saved"));
        break;
      }
      case "tp-use":
        await mutate(btn, () => api.setSchedule(tb.id, btn.dataset.iso, tb.note || ""), t("td.timeSaved"));
        break;
      case "allow-back":
        await mutate(btn, () => api.allowBack(tb.id, uidOf), t("td.allowedBack", { name: btn.dataset.name }));
        break;
      case "edit-time":
        editingTime = true;
        draw();
        setTimeout(() => qs("#et-date", sheet.body)?.focus(), 50);
        break;
      case "cancel-time":
        editingTime = false;
        draw();
        break;
      case "save-time": {
        const date = qs("#et-date", sheet.body).value;
        const time = qs("#et-time", sheet.body).value;
        const when = date && time ? new Date(`${date}T${time}`) : null;
        if (!when || Number.isNaN(+when) || when <= new Date()) {
          toast(t("err.start_in_past"), { kind: "error" });
          break;
        }
        await mutate(btn, () => api.setSchedule(tb.id, when.toISOString(), qs("#et-note", sheet.body).value), t("td.timeSaved"));
        break;
      }
      case "add-start": {
        const d = qs("#my-details", sheet.body);
        if (!d) break;
        d.open = true;
        const input = d.querySelector('input[type="text"], input[type="search"], input');
        d.scrollIntoView({ behavior: "smooth", block: "start" });
        setTimeout(() => input?.focus({ preventScroll: true }), 350);
        break;
      }
      case "join":
        if (!tb.is_private) {
          if (tb.community === "women" && !qs("#w-ok", sheet.body)?.checked) {
            toast(t("com.womenNeedConfirm"), { kind: "error" });
            qs("#w-ok", sheet.body)?.focus();
            break;
          }
          if (!(await readyToMeetStrangers())) break;
        }
        await mutate(btn, async () => {
          const o = detailsPayload();
          const r = await api.requestJoin(tb.id, o);
          if (o.cuisine) await api.setCraving(tb.id, o.cuisine);
          await saveDiet();
          toast(r.status === "joined" ? t("td.joined") : t("td.requested"));
          if (tb.is_private && !o.start_label) setTimeout(() => toast(t("td.addStartNudge")), 1200);
        });
        break;
      case "change-venue":
        changingVenue = true;
        suggestKey = "";
        draw();
        break;
      case "keep-venue":
        changingVenue = false;
        draw();
        break;
      case "cap":
        await mutate(btn, () => api.setCapacity(tb.id, tb.capacity + Number(btn.dataset.d)), t("td.seatsDone"));
        break;
      case "save-details":
        await mutate(btn, async () => {
          const o = detailsPayload();
          await api.updateMembership(tb.id, o);
          await api.setCraving(tb.id, o.cuisine);
          await saveDiet();
        }, t("td.saved"));
        break;
      case "leave": {
        const ok = await confirmDialog({ title: t(tb.my_status === "requested" ? "td.withdrawQ" : "td.leaveQ"), body: t("td.leaveBody"), confirmLabel: t("td.leaveYes"), danger: true });
        if (ok) await mutate(btn, () => api.leaveTable(tb.id), t("td.left"));
        break;
      }
      case "accept":
        await mutate(btn, () => api.respondJoin(tb.id, uidOf, true), t("td.accepted"));
        break;
      case "decline":
        await mutate(btn, () => api.respondJoin(tb.id, uidOf, false), t("td.declinedToast"));
        break;
      case "remove": {
        const ok = await confirmDialog({ title: t("td.removeQ", { name: btn.dataset.name }), body: t("td.removeBody"), confirmLabel: t("td.remove"), danger: true });
        if (ok) await mutate(btn, () => api.removeMember(tb.id, uidOf), t("td.removed"));
        break;
      }
      case "noshow": {
        const ok = await confirmDialog({ title: t("td.noShowQ", { name: btn.dataset.name }), body: t("td.noShowBody"), confirmLabel: t("td.noShow"), danger: true });
        if (ok) await mutate(btn, () => api.markNoShow(tb.id, uidOf), t("td.noShowDone"));
        break;
      }
      case "cancel": {
        const ok = await confirmDialog({ title: t("td.cancelQ"), body: t("td.cancelBody"), confirmLabel: t("td.cancelYes"), cancelLabel: t("td.keep"), danger: true });
        if (ok) await mutate(btn, () => api.cancelTable(tb.id), t("td.cancelDone"));
        break;
      }
      case "pick": {
        choose(Number(btn.dataset.i));
        break;
      }
      case "suggest": {
        btn.disabled = true;
        await runSuggest();
        btn.disabled = false;
        break;
      }
      case "copy-private": {
        try {
          await navigator.clipboard.writeText(btn.dataset.url);
          toast(t("td.copied"));
        } catch {
          const input = qs("#pv-url", sheet.body);
          input?.focus();
          input?.select();
        }
        break;
      }
      case "use-venue": {
        const r = suggestions[Number(btn.dataset.i)];
        await chooseVenue(btn, { name: r.name, address: r.address, lat: r.lat, lng: r.lng, poi_id: r.poi_id });
        break;
      }
      case "take-proposal": {
        const v = proposals[Number(btn.dataset.i)]?.venue;
        if (v) await confirmVenue(btn, v);
        break;
      }
      case "withdraw-proposal":
        await mutate(btn, () => api.proposeVenue(tb.id, null), t("td.proposalWithdrawn"));
        break;
      case "set-venue":
        if (venuePick) await chooseVenue(btn, { name: venuePick.name, address: venuePick.address, lat: venuePick.lat, lng: venuePick.lng, poi_id: venuePick.poi_id });
        break;
      case "ics": {
        const loc = [tb.venue?.name || tb.area_label, tb.venue?.address].filter(Boolean).join(", ");
        downloadText("table-and-bloom.ics", buildICS({ id: tb.id, title: tableTitle(tb), startsAt: tb.starts_at, durationMin: 90, location: loc, description: tb.note || "Table & Bloom" }));
        break;
      }
      case "to-place":
        qs(".place-block", sheet.body)?.scrollIntoView({ behavior: "smooth", block: "start" });
        break;
      case "share": {
        const url = invitationUrl(tb, tableTitle(tb), { demo: api.mode === "demo" });
        const panel = qs("#share-link", sheet.body);
        panel.hidden = false;
        panel.innerHTML = `<label class="lbl" for="invite-url">${esc(t("invite.link"))}</label>
          <input id="invite-url" type="url" readonly value="${esc(url)}">
          <button type="button" class="btn sm" id="copy-invite">${esc(t("invite.copy"))}</button>`;
        const input = qs("#invite-url", panel);
        const copy = async () => {
          try {
            await navigator.clipboard.writeText(url);
            toast(t("td.copied"));
          } catch {
            input.focus();
            input.select();
          }
        };
        qs("#copy-invite", panel).onclick = copy;
        if (navigator.share) {
          try {
            await navigator.share({ title: tableTitle(tb), url });
          } catch (error) {
            if (error.name !== "AbortError") await copy();
          }
        } else await copy();
        break;
      }
      case "reflect": {
        const { openReflectForm } = await import("./reflect.js");
        closeSheet({ silent: true });
        history.replaceState(null, "", `#${state.baseView}`);
        openReflectForm({ table_id: tb.id, table_title: tableTitle(tb), onSaved: () => go("#journal") });
        break;
      }
      case "feel": {
        closeSheet({ silent: true });
        history.replaceState(null, "", `#${state.baseView}`);
        openFeelingForm({ table_id: tb.id, title: tableTitle(tb), onSaved: () => go(`#t-${tb.id}`) });
        break;
      }
      case "add-photo":
        qs("#ph-input", sheet.body)?.click();
        break;
      case "open-photo":
        openPhoto(Number(btn.dataset.i));
        break;
      case "ff":
        await mutate(btn, () => api.demoFastForward(tb.id), t("td.demoFFDone"));
        break;
      case "safety":
        openSafety(tb, { onReport: () => askReport({ table_id: tb.id, user_id: null, name: tableTitle(tb) }) });
        break;
      case "report-host":
        await askReport({ table_id: tb.id, user_id: tb.host_id, name: tb.host?.display_name });
        break;
      case "report-user":
        await askReport({ table_id: tb.id, user_id: uidOf, name: btn.dataset.name });
        break;
    }
  });

  await reload();

  // Keep an open sheet fresh: the host can change the venue, or guests can join, while someone is looking at it.
  const signature = (x) => JSON.stringify([
    x.venue?.id, x.venue?.name, x.area_label, x.status, x.seats_taken, x.my_status, x.starts_at, x.capacity,
    (x.members || []).map((m) => [m.user_id, m.status, m.start_lat, m.start_lng, m.cuisine]),
  ]);
  async function refreshQuietly() {
    if (sheet.closed || !tb || uploading || document.visibilityState !== "visible") return;
    let fresh;
    try {
      fresh = await api.getTable(id);
    } catch {
      return;
    }
    if (sheet.closed || signature(fresh) === signature(tb)) return;
    // Never wipe something the person is typing or choosing; try again on the next tick.
    const el = document.activeElement;
    const typing = sheet.body.contains(el) && /^(INPUT|TEXTAREA)$/.test(el.tagName) && el.value;
    if (typing || startPick || venuePick || dietPick) return;
    const venueChanged = (fresh.venue?.id || null) !== (tb.venue?.id || null);
    tb = fresh;
    draw();
    if (venueChanged && tb.venue?.name) toast(t("td.venueChanged", { name: tb.venue.name }));
  }
  const offLive = api.onLive?.((p) => {
    if (sheet.closed) offLive?.();
    else if (!p.table || p.table === id) refreshQuietly();
  });
  const timer = setInterval(() => {
    if (sheet.closed) {
      clearInterval(timer);
      offLive?.();
    } else refreshQuietly();
  }, 10000);
  const onVisible = () => {
    if (sheet.closed) document.removeEventListener("visibilitychange", onVisible);
    else if (document.visibilityState === "visible") refreshQuietly();
  };
  document.addEventListener("visibilitychange", onVisible);
  return sheet;
}

/** Report dialog (reason + optional note + optional block). */
export function askReport({ table_id, user_id, name }) {
  return new Promise((resolve) => {
    const before = document.activeElement;
    const el = document.createElement("div");
    el.className = "dialog-backdrop";
    el.innerHTML = `
      <form class="dialog" role="dialog" aria-modal="true" aria-labelledby="rp-t" style="max-height:90vh;overflow:auto">
        <h3 id="rp-t">${esc(t("rep.title", { name: name || "" }))}</h3>
        <fieldset class="seg"><legend class="sr-only">${esc(t("rep.reason"))}</legend>
          ${REPORT_REASONS.map((r, i) => `<label><input type="radio" name="reason" value="${r}" ${i === 0 ? "checked" : ""}> <span>${esc(t("rep." + r))}</span></label>`).join("")}
        </fieldset>
        <div class="field"><label for="rp-d">${esc(t("rep.details"))}</label><textarea id="rp-d" maxlength="1000"></textarea></div>
        ${user_id ? `<label class="row" style="margin-bottom:8px"><input type="checkbox" name="block" style="width:20px;height:20px;accent-color:var(--green-700)"> <span>${esc(t("rep.alsoBlock", { name: name || "" }))}</span></label>` : ""}
        <p class="hint">${esc(t("rep.note"))}</p>
        <div class="dialog-actions"><button type="button" class="btn ghost" data-no>${esc(t("common.cancel"))}</button><button type="submit" class="btn danger">${esc(t("rep.send"))}</button></div>
      </form>`;
    const done = (v) => {
      el.remove();
      before?.focus?.({ preventScroll: true });
      resolve(v);
    };
    el.addEventListener("click", (e) => e.target === el && done(false));
    el.addEventListener("keydown", (e) => e.key === "Escape" && (e.stopPropagation(), done(false)));
    qs("[data-no]", el).addEventListener("click", () => done(false));
    qs("form", el).addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const btn = qs('[type="submit"]', el);
      btn.disabled = true;
      try {
        await api.reportContent({ table_id, user_id, reason: fd.get("reason"), details: qs("#rp-d", el).value });
        if (fd.get("block") && user_id) await api.blockUser(user_id);
        toast(fd.get("block") ? t("rep.doneBlocked") : t("rep.done"));
        bus.emit("tables-changed");
        done(true);
      } catch (err) {
        btn.disabled = false;
        showError(err);
      }
    });
    document.body.appendChild(el);
    qs("input", el).focus();
  });
}
