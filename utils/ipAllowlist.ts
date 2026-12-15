type IpGuardResult = {
  allowed: boolean;
  ip?: string;
  reason?: string;
};

const IP_LOOKUP_ENDPOINTS = [
  "https://api.ipify.org?format=json",
  "https://ifconfig.co/json",
];

let cachedIp = "";
let cachedAt = 0;
const IP_CACHE_MS = 2 * 60 * 1000;

const parseAllowlist = () =>
  String((import.meta as any).env?.VITE_LOGIN_IP_ALLOWLIST || "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);

const isIpv4 = (raw: string) => {
  const parts = raw.split(".");
  if (parts.length !== 4) return false;
  return parts.every((p) => /^\d+$/.test(p) && Number(p) >= 0 && Number(p) <= 255);
};

const ipv4ToInt = (ip: string) =>
  ip.split(".").reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;

const isInCidr = (ip: string, cidr: string) => {
  const [baseIp, rawPrefix] = cidr.split("/");
  if (!isIpv4(baseIp)) return false;
  const prefix = Number(rawPrefix);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const ipInt = ipv4ToInt(ip);
  const baseInt = ipv4ToInt(baseIp);
  return (ipInt & mask) === (baseInt & mask);
};

const matchesAllowlist = (ip: string, rules: string[]) => {
  for (const rule of rules) {
    if (rule.includes("/")) {
      if (isInCidr(ip, rule)) return true;
    } else if (ip === rule) {
      return true;
    }
  }
  return false;
};

const extractIpFromPayload = (payload: any) => {
  const candidates = [
    payload?.ip,
    payload?.ip_address,
    payload?.address,
  ];
  for (const c of candidates) {
    const ip = String(c || "").trim();
    if (isIpv4(ip)) return ip;
  }
  return "";
};

const fetchPublicIp = async () => {
  const now = Date.now();
  if (cachedIp && now - cachedAt < IP_CACHE_MS) return cachedIp;

  const results = await Promise.allSettled(IP_LOOKUP_ENDPOINTS.map(async (endpoint) => {
    const resp = await fetch(endpoint, {
      method: "GET",
      signal: AbortSignal.timeout(2500),
    });
    if (!resp.ok) return "";
    return extractIpFromPayload(await resp.json());
  }));
  const ip = results
    .filter((result): result is PromiseFulfilledResult<string> => result.status === "fulfilled")
    .map((result) => result.value)
    .find(Boolean) || "";
  if (ip) {
    cachedIp = ip;
    cachedAt = now;
    return ip;
  }
  return "";
};

export async function checkStaffAdminIpAllowlist(): Promise<IpGuardResult> {
  const rules = parseAllowlist();
  if (rules.length === 0) {
    return { allowed: true, reason: "No IP allowlist configured." };
  }

  const ip = await fetchPublicIp();
  if (!ip) {
    return {
      allowed: false,
      reason: "Could not verify network IP. Connect to approved store Wi-Fi and retry.",
    };
  }

  if (!matchesAllowlist(ip, rules)) {
    return {
      allowed: false,
      ip,
      reason: `This network is not approved for staff/admin access (IP: ${ip}).`,
    };
  }

  return { allowed: true, ip };
}

