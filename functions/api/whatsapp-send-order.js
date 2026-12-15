const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });

const normalizeIndianPhone = (raw) => {
  const digits = String(raw || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 12 && digits.startsWith("91")) return digits;
  return digits;
};

const sendWhatsAppMessage = async (url, token, body) => {
  const resp = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body)
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const err = new Error("WhatsApp API request failed");
    err.status = resp.status;
    err.details = data;
    throw err;
  }
  return data;
};

export async function onRequestPost(context) {
  const token = context.env.WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = context.env.WHATSAPP_PHONE_NUMBER_ID;
  const graphVersion = context.env.WHATSAPP_GRAPH_VERSION || "v21.0";
  const templateName = context.env.WHATSAPP_TEMPLATE_NAME || "";
  const templateLang = context.env.WHATSAPP_TEMPLATE_LANG || "en";

  if (!token || !phoneNumberId) {
    return json({ error: "WhatsApp is not configured on server" }, 500);
  }

  const messagesUrl = `https://graph.facebook.com/${graphVersion}/${phoneNumberId}/messages`;
  const mediaUrl = `https://graph.facebook.com/${graphVersion}/${phoneNumberId}/media`;

  try {
    const form = await context.request.formData();
    const to = normalizeIndianPhone(form.get("to"));
    const text = String(form.get("text") || "").trim();
    const templateParamsRaw = String(form.get("template_params") || "").trim();
    const filename = String(form.get("filename") || "OPTILLIO_ORDER.pdf");
    const file = form.get("file");

    if (!to || !text) {
      return json({ error: 'Both "to" and "text" are required' }, 400);
    }
    if (!file || typeof file === "string") {
      return json({ error: '"file" (PDF) is required' }, 400);
    }

    const mediaForm = new FormData();
    mediaForm.append("messaging_product", "whatsapp");
    mediaForm.append("file", file, filename);

    const mediaResp = await fetch(mediaUrl, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: mediaForm
    });
    const mediaData = await mediaResp.json().catch(() => ({}));
    if (!mediaResp.ok || !mediaData?.id) {
      return json({ error: "WhatsApp media upload failed", details: mediaData }, mediaResp.status || 500);
    }

    let templateResult = null;
    let templateError = null;
    if (templateName) {
      let templateParams = [text];
      if (templateParamsRaw) {
        try {
          const parsed = JSON.parse(templateParamsRaw);
          if (Array.isArray(parsed) && parsed.length > 0) {
            templateParams = parsed.map((v) => String(v ?? ""));
          }
        } catch {
          // fall back to single text parameter
        }
      }
      const templatePayload = {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to,
        type: "template",
        template: {
          name: templateName,
          language: { code: templateLang },
          components: [
            {
              type: "body",
              parameters: templateParams.map((p) => ({ type: "text", text: p }))
            }
          ]
        }
      };
      try {
        templateResult = await sendWhatsAppMessage(messagesUrl, token, templatePayload);
      } catch (err) {
        templateError = err?.details || err?.message || String(err);
      }
    }

    const documentPayload = {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "document",
      document: {
        id: mediaData.id,
        filename
      }
    };
    const documentResult = await sendWhatsAppMessage(messagesUrl, token, documentPayload);
    let textResult = null;
    if (!templateResult) {
      const textPayload = {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to,
        type: "text",
        text: {
          body: text,
          preview_url: true
        }
      };
      textResult = await sendWhatsAppMessage(messagesUrl, token, textPayload);
    }

    return json({ ok: true, templateResult, templateError, documentResult, textResult }, 200);
  } catch (error) {
    return json(
      {
        error: error?.message || "Failed to process WhatsApp send",
        details: error?.details || String(error)
      },
      error?.status || 500
    );
  }
}
