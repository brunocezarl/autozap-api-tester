/**
 * Lógica do painel — cada teste chama POST /api/proxy no servidor local.
 * Endpoints reais usam prefixo /v1/ (ex: /v1/leads).
 */

const store = {
  leadId: localStorage.getItem("autozap.leadId") || "",
  instanceId: localStorage.getItem("autozap.instanceId") || "",
  appointmentId: localStorage.getItem("autozap.appointmentId") || "",
  quoteId: localStorage.getItem("autozap.quoteId") || "",
};

const idFields = {
  leadId: "lead-id",
  instanceId: "instance-id",
  appointmentId: "appointment-id",
  quoteId: "quote-id",
};

const responseEl = document.getElementById("response");
const webhooksEl = document.getElementById("webhooks");
const statusDot = document.getElementById("status-dot");
const statusLabel = document.getElementById("status-label");
const statusDetail = document.getElementById("status-detail");
const webhookUrlEl = document.getElementById("webhook-url");
const monitorBtn = document.getElementById("toggle-monitor");
const monitorStatusEl = document.getElementById("monitor-status");
const monitorLabelEl = document.getElementById("monitor-label");
const lastInboundCard = document.getElementById("last-inbound");
const lastInboundTime = document.getElementById("last-inbound-time");
const lastInboundPhone = document.getElementById("last-inbound-phone");
const lastInboundContent = document.getElementById("last-inbound-content");

const monitor = {
  active: false,
  timer: null,
  lastInboundId: localStorage.getItem("autozap.lastInboundId") || "",
  pollMs: 4000,
};

document.querySelectorAll("[data-test]").forEach((button) => {
  button.addEventListener("click", () => runTest(button.dataset.test));
});

document.getElementById("clear-response").addEventListener("click", () => {
  responseEl.textContent = "Aguardando teste...";
});

document.getElementById("refresh-webhooks").addEventListener("click", loadWebhooks);

monitorBtn.addEventListener("click", toggleMonitor);

Object.entries(idFields).forEach(([key, elementId]) => {
  const input = document.getElementById(elementId);
  if (!input) return;
  input.value = store[key] || "";
  input.addEventListener("input", () => saveId(key, input.value.trim()));
});

refreshSavedIds();
checkHealth();
loadWebhooks();
setInterval(loadWebhooks, 5000);

async function runTest(name) {
  responseEl.textContent = "Enviando requisição...";

  try {
    syncStoreFromInputs();

    if (needsLeadId(name) || name === "create-appointment" || name === "create-quote") {
      await ensureLeadId();
    }
    if (needsInstanceId(name)) await ensureInstanceId();
    if (needsAppointmentId(name)) {
      await ensureAppointmentId();
    }
    if (needsQuoteId(name)) await ensureQuoteId();

    syncInputsFromStore();

    if (name === "instance-status") {
      const result = await fetchInstanceStatus();
      responseEl.textContent = JSON.stringify(result, null, 2);
      return;
    }

    const request = buildRequest(name);
    const result = await apiProxy(request);
    responseEl.textContent = formatResult(name, result);
    captureIds(name, result);

    if (name === "list-inbound-messages" || name === "list-messages") {
      updateInboundFromMessages(result);
    }

    refreshSavedIds();
  } catch (error) {
    responseEl.textContent = JSON.stringify(
      { ok: false, error: error.message, source: classifyErrorSource(error) },
      null,
      2
    );
  }
}

function buildRequest(name) {
  syncStoreFromInputs();

  const phone = document.getElementById("phone").value.trim();
  const message = document.getElementById("message").value.trim();
  const { startTime, endTime } = buildAppointmentTimes();

  const tests = {
    "list-leads": () => ({
      method: "GET",
      path: "/v1/leads",
      query: { page: 1, limit: 10 },
    }),
    "create-lead": () => ({
      method: "POST",
      path: "/v1/leads",
      body: {
        name: "Lead Teste MVP",
        phone: phone || "5511999999999",
        source: "api-tester",
        status: "new",
      },
    }),
    "get-lead": () => ({
      method: "GET",
      path: `/v1/leads/${requiredId("leadId")}`,
    }),
    "update-lead": () => ({
      method: "PATCH",
      path: `/v1/leads/${requiredId("leadId")}`,
      body: { status: "qualified" },
    }),
    "delete-lead": () => ({
      method: "DELETE",
      path: `/v1/leads/${requiredId("leadId")}`,
    }),
    "send-message": () => ({
      method: "POST",
      path: "/v1/messages/send",
      body: {
        phone: phone || "5511999999999",
        message: message || "Olá! Teste da API AutoZap.",
      },
    }),
    "list-messages": () => ({
      method: "GET",
      path: "/v1/messages",
      query: buildMessagesQuery(),
    }),
    "list-inbound-messages": () => ({
      method: "GET",
      path: "/v1/messages",
      query: buildMessagesQuery({ inboundOnly: true }),
    }),
    "list-instances": () => ({
      method: "GET",
      path: "/v1/instances",
    }),
    "list-appointments": () => ({
      method: "GET",
      path: "/v1/appointments",
    }),
    "create-appointment": () => ({
      method: "POST",
      path: "/v1/appointments",
      body: buildAppointmentBody(startTime, endTime, phone),
    }),
    "update-appointment": () => ({
      method: "PATCH",
      path: `/v1/appointments/${requiredId("appointmentId")}`,
      body: { title: "Consulta teste MVP (atualizada)" },
    }),
    "cancel-appointment": () => ({
      method: "DELETE",
      path: `/v1/appointments/${requiredId("appointmentId")}`,
    }),
    "list-quotes": () => ({
      method: "GET",
      path: "/v1/quotes",
    }),
    "create-quote": () => ({
      method: "POST",
      path: "/v1/quotes",
      body: {
        title: "Proposta teste MVP",
        items: [{ name: "Serviço A", qty: 1, price: 150 }],
        notes: "Orçamento criado pelo painel local",
        ...(store.leadId ? { lead_id: store.leadId } : {}),
      },
    }),
    "accept-quote": () => ({
      method: "PATCH",
      path: `/v1/quotes/${requiredId("quoteId")}/status`,
      body: { status: "accepted" },
    }),
  };

  const build = tests[name];
  if (!build) throw new Error(`Teste desconhecido: ${name}`);
  return build();
}

function needsLeadId(name) {
  return ["get-lead", "update-lead", "delete-lead"].includes(name);
}

function needsInstanceId(name) {
  return name === "instance-status";
}

function needsAppointmentId(name) {
  return ["update-appointment", "cancel-appointment"].includes(name);
}

function needsQuoteId(name) {
  return name === "accept-quote";
}

async function ensureLeadId() {
  syncStoreFromInputs();
  if (store.leadId) return;

  const result = await apiProxy({
    method: "GET",
    path: "/v1/leads",
    query: { limit: 1 },
  });

  captureIds("list-leads", result);
  syncInputsFromStore();

  if (!store.leadId) {
    throw new Error(
      "Nenhum lead encontrado. Clique em «Criar lead teste» primeiro."
    );
  }
}

async function ensureInstanceId() {
  syncStoreFromInputs();
  if (store.instanceId) return;

  const result = await apiProxy({ method: "GET", path: "/v1/instances" });
  captureIds("list-instances", result);
  syncInputsFromStore();

  if (!store.instanceId) {
    throw new Error("Nenhuma instância WhatsApp conectada.");
  }
}

async function ensureAppointmentId() {
  syncStoreFromInputs();
  if (store.appointmentId) {
    syncInputsFromStore();
    return;
  }

  const result = await apiProxy({
    method: "GET",
    path: "/v1/appointments",
    query: { limit: 10 },
  });
  captureIds("list-appointments", result, { force: false });
  syncInputsFromStore();
  if (store.appointmentId) return;

  await ensureLeadId();
  syncStoreFromInputs();

  const { startTime, endTime } = buildAppointmentTimes();
  let created;
  try {
    created = await apiProxy({
      method: "POST",
      path: "/v1/appointments",
      body: buildAppointmentBody(startTime, endTime),
    });
  } catch (error) {
    throw new Error(
      `Sem agendamento e falha ao criar automaticamente: ${error.message}`
    );
  }

  if (!created.ok) {
    const msg =
      extractApiError(created) ||
      created.data?.error?.message ||
      created.data?.message ||
      "Falha ao criar agendamento";
    throw new Error(msg);
  }

  captureIds("create-appointment", created);
  syncInputsFromStore();

  if (!store.appointmentId) {
    throw new Error(
      "API criou o agendamento, mas o painel não recebeu o ID. Clique em «Listar» em Agendamentos."
    );
  }
}

function buildMessagesQuery(options = {}) {
  const { inboundOnly = false } = options;
  const phone = document.getElementById("phone").value.trim();
  const query = { limit: 20 };

  if (phone) query.phone = phone;
  if (inboundOnly) query.direction = "inbound";
  if (store.leadId) query.lead_id = store.leadId;

  return query;
}

function buildAppointmentTimes() {
  const start = new Date();
  start.setDate(start.getDate() + 1);
  start.setHours(10, 0, 0, 0);

  const end = new Date(start);
  end.setHours(end.getHours() + 1);

  return {
    startTime: start.toISOString(),
    endTime: end.toISOString(),
  };
}

function buildAppointmentBody(startTime, endTime, phone = "") {
  if (!store.leadId) {
    throw new Error("Lead ID obrigatório para agendamento — liste ou crie um lead.");
  }

  return {
    title: "Consulta teste MVP",
    start_time: startTime,
    end_time: endTime,
    lead_id: store.leadId,
    notes: "Agendamento criado pelo painel local",
    ...(phone ? { phone } : {}),
  };
}

async function ensureQuoteId() {
  syncStoreFromInputs();
  if (store.quoteId) return;

  const result = await apiProxy({ method: "GET", path: "/v1/quotes" });
  captureIds("list-quotes", result);
  syncInputsFromStore();

  if (!store.quoteId) {
    throw new Error(
      "Nenhum orçamento encontrado. Clique em «Criar teste» (Orçamentos)."
    );
  }
}

async function fetchInstanceStatus() {
  await ensureInstanceId();

  const result = await apiProxy({ method: "GET", path: "/v1/instances" });
  const items = extractList(resolveApiPayload(result));
  const matched = items.find(
    (item) =>
      extractId(item) === store.instanceId ||
      item.instance_id === store.instanceId
  );

  return {
    ok: Boolean(matched),
    selectedId: store.instanceId,
    matchedInstance: matched || null,
    allInstances: items,
    raw: result,
  };
}

function requiredId(key) {
  syncStoreFromInputs();
  const value = String(store[key] || "").trim();
  if (!value) {
    throw new Error(`Campo ${key} vazio — preencha o ID ou crie/liste o recurso.`);
  }
  return value;
}

function syncInputsFromStore() {
  Object.entries(idFields).forEach(([key, elementId]) => {
    const input = document.getElementById(elementId);
    if (input && store[key]) {
      input.value = store[key];
    }
  });
}

function syncStoreFromInputs() {
  syncInputsFromStore();
  Object.entries(idFields).forEach(([key, elementId]) => {
    const input = document.getElementById(elementId);
    if (!input) return;
    const value = input.value.trim();
    if (value) store[key] = value;
  });
}

async function apiProxy(request) {
  let response;
  try {
    response = await fetch("/api/proxy", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    });
  } catch (error) {
    throw new Error(formatLocalFetchError(error));
  }

  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error(
      `Servidor local respondeu HTTP ${response.status} sem JSON válido.`
    );
  }

  if (!response.ok) {
    throw new Error(formatProxyError(data, response.status));
  }
  return data;
}

/** Erro de rede do navegador → servidor local provavelmente parado */
function formatLocalFetchError(error) {
  const msg = String(error?.message || "");
  const isOffline =
    msg === "Failed to fetch" ||
    error instanceof TypeError ||
    msg.includes("NetworkError") ||
    msg.includes("Load failed");

  if (isOffline) {
    return (
      "Servidor local offline. Abra um terminal na pasta do projeto, rode npm start " +
      "e acesse http://localhost:3333 (hard refresh: Cmd+Shift+R ou Ctrl+Shift+R)."
    );
  }
  return msg || "Erro de rede ao contactar o servidor local.";
}

/** Erro retornado pelo proxy local (config, timeout AutoZap, etc.) */
function formatProxyError(data, status) {
  if (data?.code === "AUTOZAP_TIMEOUT") {
    return (
      "Timeout ao contactar a API AutoZap — a requisição demorou demais. " +
      "Tente novamente ou verifique sua conexão."
    );
  }
  if (data?.code === "AUTOZAP_NETWORK") {
    return (
      "Não foi possível contactar a API AutoZap — verifique sua internet " +
      "e se api.appiautozap.com está acessível."
    );
  }
  if (status === 400 && data?.error?.includes(".env")) {
    return `${data.error} Depois reinicie com npm start.`;
  }
  return data?.error || "Falha no proxy local";
}

function captureIds(testName, result, options = {}) {
  const { force = false } = options;
  const payload = resolveApiPayload(result);

  if (testName === "create-lead") {
    const id = extractId(payload);
    if (id) saveId("leadId", id);
    capturePhone(payload?.phone);
  }

  if (testName === "get-lead") {
    capturePhone(payload?.phone);
  }

  if (testName === "list-leads") {
    const first = extractList(payload)[0];
    if (force || !store.leadId) {
      const id = extractId(first);
      if (id) saveId("leadId", id);
    }
    capturePhone(first?.phone);
  }

  if (testName === "send-message") {
    if (payload?.lead_id) saveId("leadId", payload.lead_id);
    capturePhone(payload?.phone);
  }

  if (testName === "list-instances") {
    const first = extractList(payload)[0];
    if (force || !store.instanceId) {
      const id = extractId(first);
      if (id) saveId("instanceId", id);
    }
  }

  if (testName === "create-appointment") {
    const id = extractId(payload, ["appointment_id"]);
    if (id) saveId("appointmentId", id);
  }

  if (testName === "list-appointments") {
    if (force || !store.appointmentId) {
      const id = extractId(extractList(payload)[0], ["appointment_id"]);
      if (id) saveId("appointmentId", id);
    }
  }

  if (testName === "create-quote") {
    const id = extractId(payload);
    if (id) saveId("quoteId", id);
  }

  if (testName === "list-quotes") {
    if (force || !store.quoteId) {
      const id = extractId(extractList(payload)[0]);
      if (id) saveId("quoteId", id);
    }
  }

  if (testName === "delete-lead" && result?.ok) {
    saveId("leadId", "");
  }

  if (testName === "cancel-appointment" && result?.ok) {
    saveId("appointmentId", "");
  }
}

function resolveApiPayload(result) {
  let payload = result?.data;
  if (
    payload &&
    typeof payload === "object" &&
    !Array.isArray(payload) &&
    Object.prototype.hasOwnProperty.call(payload, "data")
  ) {
    payload = payload.data;
  }
  return payload;
}

function extractList(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.items)) return payload.items;
  if (Array.isArray(payload?.data)) return payload.data;
  if (Array.isArray(payload?.results)) return payload.results;
  return [];
}

function extractId(record, extraKeys = []) {
  if (!record) return "";
  if (typeof record === "string") return record;
  if (typeof record !== "object") return "";

  for (const key of ["id", "uuid", ...extraKeys]) {
    if (record[key]) return String(record[key]);
  }
  return "";
}

function capturePhone(phone) {
  const value = String(phone || "").trim();
  if (!value) return;

  const input = document.getElementById("phone");
  if (!input) return;

  const current = input.value.trim();
  const isPlaceholder = !current || current === "5511999999999";
  if (isPlaceholder) input.value = value;
}

function formatResult(testName, result) {
  const apiError = extractApiError(result);
  const hint = apiHint(testName, result, apiError);

  const inboundSummary = inboundSummaryForResult(testName, result);
  const base = inboundSummary ? { inboundSummary, ...result } : result;

  if (!hint) {
    return JSON.stringify(base, null, 2);
  }

  return JSON.stringify({ ...base, hint }, null, 2);
}

function inboundSummaryForResult(testName, result) {
  if (!result?.ok) return null;
  if (testName !== "list-inbound-messages" && testName !== "list-messages") {
    return null;
  }

  const messages = extractList(resolveApiPayload(result));
  const inbound = messages.filter(isInboundMessage);
  if (!inbound.length) {
    return {
      totalInbound: 0,
      note: "Nenhuma resposta inbound encontrada para este filtro.",
    };
  }

  const latest = inbound[0];
  return {
    totalInbound: inbound.length,
    latestInbound: {
      id: extractId(latest),
      phone: latest.chat_id || latest.phone || null,
      content: latest.content || latest.message || null,
      created_at: latest.created_at || null,
      direction: latest.direction,
    },
  };
}

function isInboundMessage(message) {
  const direction = String(message?.direction || "").toLowerCase();
  return direction === "inbound" || direction === "incoming";
}

function updateInboundFromMessages(result) {
  const messages = extractList(resolveApiPayload(result));
  const inbound = messages.filter(isInboundMessage);
  if (!inbound.length) return;

  const latest = inbound[0];
  const id = extractId(latest);
  if (!id) return;

  showInboundCard(latest);

  if (monitor.active && id !== monitor.lastInboundId) {
    monitor.lastInboundId = id;
    localStorage.setItem("autozap.lastInboundId", id);
    monitorLabelEl.textContent = `Nova resposta detectada (${formatLocalTime(latest.created_at)})`;
  }
}

function showInboundCard(message) {
  lastInboundCard.classList.remove("hidden");
  lastInboundTime.textContent = formatLocalTime(message.created_at);
  lastInboundPhone.textContent = `De: ${message.chat_id || message.phone || "—"}`;
  lastInboundContent.textContent = message.content || message.message || "—";
}

function formatLocalTime(value) {
  if (!value) return "—";
  try {
    return new Date(value).toLocaleString("pt-BR");
  } catch {
    return String(value);
  }
}

async function toggleMonitor() {
  if (monitor.active) {
    stopMonitor();
    return;
  }

  syncStoreFromInputs();
  const phone = document.getElementById("phone").value.trim();
  if (!phone) {
    responseEl.textContent = JSON.stringify(
      {
        ok: false,
        error:
          "Informe o telefone do lead (ou liste leads) antes de monitorar respostas.",
      },
      null,
      2
    );
    return;
  }

  monitor.active = true;
  monitorBtn.textContent = "Parar monitor";
  monitorBtn.classList.add("danger");
  monitorStatusEl.classList.remove("hidden");
  monitorLabelEl.textContent = `Monitorando ${phone} (a cada ${monitor.pollMs / 1000}s)…`;

  await pollInboundOnce({ announce: false, initialize: true });
  monitor.timer = setInterval(
    () => pollInboundOnce({ announce: false }),
    monitor.pollMs
  );
}

function stopMonitor() {
  monitor.active = false;
  if (monitor.timer) {
    clearInterval(monitor.timer);
    monitor.timer = null;
  }
  monitorBtn.textContent = "Monitorar respostas";
  monitorBtn.classList.remove("danger");
  monitorStatusEl.classList.add("hidden");
}

async function pollInboundOnce(options = {}) {
  const { announce = true, initialize = false } = options;

  try {
    const result = await apiProxy({
      method: "GET",
      path: "/v1/messages",
      query: buildMessagesQuery({ inboundOnly: true }),
    });

    const messages = extractList(resolveApiPayload(result));
    const inbound = messages.filter(isInboundMessage);
    const latest = inbound[0];
    const latestId = extractId(latest);

    if (initialize && latestId) {
      monitor.lastInboundId = latestId;
      localStorage.setItem("autozap.lastInboundId", latestId);
      monitorLabelEl.textContent = `Monitorando (última: ${formatLocalTime(latest.created_at)})`;
    }

    updateInboundFromMessages(result);

    if (announce) {
      responseEl.textContent = formatResult("list-inbound-messages", result);
    }
  } catch (error) {
    if (announce) {
      responseEl.textContent = JSON.stringify(
        { ok: false, error: error.message },
        null,
        2
      );
    }
    monitorLabelEl.textContent = `Erro no monitor: ${error.message}`;
  }
}

function extractApiError(result) {
  const err = result?.data?.error ?? result?.data?.data?.error;
  if (!err) return "";
  if (typeof err === "string") return err;
  return err.message || err.code || "";
}

function apiHint(testName, result, apiError) {
  if (result?.ok) return "";

  if (testName === "send-message" && result?.status === 500) {
    return (
      "Falha no envio (API). Use um telefone com WhatsApp ativo — clique em «Listar leads» " +
      "para preencher o campo Telefone automaticamente, ou informe um número real com DDI."
    );
  }

  if (testName === "create-quote" && result?.status === 500) {
    return (
      "Erro interno na API ao criar orçamento (db_error). O payload está correto; " +
      "isso precisa ser corrigido no lado AutoZap."
    );
  }

  if (testName === "accept-quote" && !store.quoteId) {
    return "Nenhum orçamento disponível — crie um no painel ou informe o Quote ID.";
  }

  if (apiError && testName === "get-lead") {
    return "Lead não encontrado. Confira o Lead ID ou clique em «Listar leads» / «Criar lead teste».";
  }

  return "";
}

function saveId(key, value) {
  const normalized = String(value ?? "").trim();
  store[key] = normalized;

  if (normalized) {
    localStorage.setItem(`autozap.${key}`, normalized);
  } else {
    localStorage.removeItem(`autozap.${key}`);
  }

  const elementId = idFields[key];
  const input = elementId ? document.getElementById(elementId) : null;
  if (input) input.value = normalized;
}

function refreshSavedIds() {
  syncInputsFromStore();
}

async function checkHealth() {
  try {
    const response = await fetch("/api/health");
    const data = await response.json();

    webhookUrlEl.textContent = data.webhookUrl;

    if (data.configured) {
      statusDot.className = "dot ok";
      statusLabel.textContent = "Chaves configuradas";
      statusDetail.textContent = "Pronto para testar a API.";
      await preloadIds();
    } else {
      statusDot.className = "dot error";
      statusLabel.textContent = "Chaves faltando";
      statusDetail.textContent = "Copie .env.example para .env e reinicie.";
    }
  } catch {
    statusDot.className = "dot error";
    statusLabel.textContent = "Servidor offline";
    statusDetail.textContent = "Rode npm start no terminal.";
  }
}

async function preloadIds() {
  try {
    syncStoreFromInputs();

    const leads = await apiProxy({
      method: "GET",
      path: "/v1/leads",
      query: { limit: 1 },
    });

    if (!store.leadId) {
      captureIds("list-leads", leads);
    } else {
      capturePhone(extractList(resolveApiPayload(leads))[0]?.phone);
    }

    if (!store.instanceId) {
      const instances = await apiProxy({
        method: "GET",
        path: "/v1/instances",
      });
      captureIds("list-instances", instances);
    }

    if (!store.appointmentId) {
      const appointments = await apiProxy({
        method: "GET",
        path: "/v1/appointments",
        query: { limit: 1 },
      });
      captureIds("list-appointments", appointments);
    }

    refreshSavedIds();
    await preloadLastInbound();
  } catch {
    // Falha silenciosa no preload — usuário pode testar manualmente
  }
}

async function loadWebhooks() {
  try {
    const response = await fetch("/api/webhook-events");
    const data = await response.json();

    if (!data.events?.length) {
      webhooksEl.textContent = "Nenhum webhook ainda.";
      return;
    }

    const formatted = data.events.map(formatWebhookEvent);
    webhooksEl.textContent = JSON.stringify(formatted, null, 2);

    const inboundEvent = formatted.find((event) => event.isInboundMessage);
    if (inboundEvent?.parsedBody) {
      showInboundCardFromWebhook(inboundEvent.parsedBody);
    }
  } catch (error) {
    webhooksEl.textContent = formatLocalFetchError(error);
  }
}

function formatWebhookEvent(event) {
  const body = event.body;
  const summary = summarizeWebhookBody(body);

  return {
    id: event.id,
    receivedAt: event.receivedAt,
    verified: event.verified,
    isInboundMessage: summary.isInboundMessage,
    eventType: summary.eventType,
    phone: summary.phone,
    content: summary.content,
    parsedBody: summary.parsedBody,
    rawBody: body,
  };
}

function summarizeWebhookBody(body) {
  if (!body || typeof body !== "object") {
    return {
      isInboundMessage: false,
      eventType: null,
      phone: null,
      content: null,
      parsedBody: null,
    };
  }

  const eventType = body.event || body.type || body.event_type || null;
  const data = body.data || body.payload || body.message || body;

  const direction = String(
    data.direction || data.message_direction || data.message_type || ""
  ).toLowerCase();

  const isInboundMessage =
    eventType === "message.received" ||
    direction === "inbound" ||
    direction === "incoming" ||
    data.direction === "incoming";

  const phone =
    data.contact_phone ||
    data.phone ||
    data.chat_id ||
    data.remote_jid?.replace(/@.*/, "") ||
    null;

  const content =
    data.message_content ||
    data.content ||
    data.body ||
    data.message ||
    data.text ||
    null;

  return {
    isInboundMessage,
    eventType,
    phone,
    content,
    parsedBody:
      isInboundMessage && (content || phone)
        ? { phone, content, created_at: body.timestamp || body.received_at }
        : null,
  };
}

function showInboundCardFromWebhook(payload) {
  showInboundCard({
    chat_id: payload.phone,
    content: payload.content,
    created_at: payload.created_at,
  });
}

async function preloadLastInbound() {
  try {
    syncStoreFromInputs();
    const result = await apiProxy({
      method: "GET",
      path: "/v1/messages",
      query: buildMessagesQuery({ inboundOnly: true }),
    });
    updateInboundFromMessages(result);
  } catch {
    // opcional no boot
  }
}

function classifyErrorSource(error) {
  const msg = String(error?.message || "");
  if (msg.includes("Servidor local offline")) return "local_server";
  if (msg.includes("API AutoZap")) return "autozap_network";
  if (msg.includes("Timeout")) return "autozap_timeout";
  if (msg.includes(".env")) return "local_config";
  return "local";
}
