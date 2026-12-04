import axios, { AxiosInstance, AxiosResponse, AxiosError } from "axios";
import { store } from "../Redux/store";
import type { RootState } from "../Redux/store";
import { getMojoEventApiBaseUrl, getYatraProdInvoiceAuth, YATRA_PROD_INVOICE_API_HOST } from "../utils/partnerAccess";
import { omitClientIdForPartner } from "../utils/partnerDisplayLabels";
import {
  isAggregatorSession,
  refreshSessionTokens,
} from "../utils/sessionTokenRefresh";
import { resolveViaDomain } from "./runtimeHosts";

/** Used only when login did not return a Yatra host and the session is not prod or preprod. */
const YATRA_DEV_API_HOST = "https://yata-devapi.bookairportcab.com";
const YATRA_PREPROD_API_HOST = "https://yata-preprodapi.bookairportcab.com";

function yatraHostForSession(pwd: Record<string, { host?: string } | undefined>): string {
  const explicit = String(pwd?.yatra?.host || "").replace(/\/$/, "");
  if (explicit) return explicit;

  const hosts = Object.values(pwd || {})
    .map((entry) => String(entry?.host || "").toLowerCase())
    .filter(Boolean);
  const prod = hosts.some(
    (host) => host.includes("prod") && !host.includes("preprod") && !host.includes("dev")
  );
  if (prod) return YATRA_PROD_INVOICE_API_HOST;
  if (hosts.some((host) => host.includes("preprod"))) return YATRA_PREPROD_API_HOST;

  const devPanel = String(import.meta.env.VITE_domain || "").includes("mojo-bk-dev");
  return devPanel ? YATRA_DEV_API_HOST : YATRA_PROD_INVOICE_API_HOST;
}

const USE_READ = import.meta.env.VITE_USE_READ_API === "true";

const normalizeApiPath = (baseURL: string | undefined, path: string): string => {
  const base = String(baseURL ?? "").replace(/\/$/, "");
  if (base.endsWith("/api/v1") && path.startsWith("/api/v1/")) {
    return path.slice("/api/v1".length);
  }
  return path;
};

/** True for AbortController cancel / axios cancel — not a real failure. */
export const isRequestCanceled = (error: unknown): boolean => {
  const err = error as AxiosError & { name?: string; code?: string };
  return (
    err?.code === "ERR_CANCELED" ||
    err?.name === "CanceledError" ||
    err?.name === "AbortError" ||
    axios.isCancel(error)
  );
};

function shouldHardRedirectToLogin(
  status: number | undefined,
  redirectOnForbidden = true
): boolean {
  if (!redirectOnForbidden || status !== 403) return false;
  const state = store.getState() as RootState;
  if (isAggregatorSession(state)) return false;
  return true;
}

function isUnauthorizedStatus(status: number | undefined): boolean {
  return status === 401;
}

/** On 401 for aggregator sessions, refresh once and retry the request builder. */
async function withSessionRetry<T>(
  run: () => Promise<T>,
  alreadyRetried = false
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isRequestCanceled(error)) throw error;
    const axiosErr = error as AxiosError;
    if (
      !alreadyRetried &&
      isUnauthorizedStatus(axiosErr.response?.status) &&
      isAggregatorSession()
    ) {
      const refreshed = await refreshSessionTokens();
      if (refreshed) {
        return withSessionRetry(run, true);
      }
    }
    throw error;
  }
}

/**
 * Builds an Axios instance based on partner, token, and whether it’s multipart.
 */
const getApiInstance = (partner: string, multipart = false): AxiosInstance => {
  const state = store.getState() as RootState;
  const { login_JWT, partner_wise_data } = state.authStore;

  let apiDomain = resolveViaDomain();
  let token = "";

  if (partner === "mojoboxx") {
    token = "";
    apiDomain = resolveViaDomain();
  }
  else if (partner == "mojo") {
    token = "";
    apiDomain = import.meta.env.VITE_MOJO_domain as string;
  }
  else if (partner === "read") {
  const readData = partner_wise_data?.[0]?.read;

  token = readData?.auth || "";
  apiDomain = readData?.host || "";
}
  else if (partner === "yatra") {
    const pwd = partner_wise_data?.[0] ?? {};
    const yatraData = pwd.yatra;
    const hasYatraConfig =
      yatraData && Object.keys(yatraData).length > 0 && yatraData.host;

    if (hasYatraConfig) {
      token = yatraData.auth;
      apiDomain = yatraData.host;
    } else {
      apiDomain = YATRA_PROD_INVOICE_API_HOST;
      token = getYatraProdInvoiceAuth(pwd, login_JWT);
    }
  }
  else {
    const partnerData = partner_wise_data?.[0]?.[partner];
    const aggregatorData = partner_wise_data?.[0]?.aggregator;
    const isPartner = partnerData && Object.keys(partnerData).length > 0;

    if (isPartner) {
      token = partnerData.auth;
      apiDomain = String(partnerData.host || "").replace(/\/$/, "") || resolveViaDomain();
    } else if (aggregatorData?.auth) {
      // Aggregator login only stores aggregator.* — reuse its viaVIP token/host.
      token = aggregatorData.auth;
      apiDomain =
        String(aggregatorData.host || "").replace(/\/$/, "") || resolveViaDomain();
    } else {
      token = login_JWT;
      apiDomain = resolveViaDomain();
    }
  }

  const headers = {
    Accept: "application/json",
    "Content-Type": multipart ? "multipart/form-data" : "application/json",
    Authorization: token ? `Bearer ${token}` : "",
  };

  return axios.create({
    baseURL: apiDomain,
    headers,
    // Keep generous: browser only allows ~6 connections/host; queued calls still consume timeout
    timeout: 60000,
  });
};

/*** Generic POST API wrapper */
export async function PostAPI<TRes, TBody = any>(
  partner: string,
  URL: string,
  Body: TBody,
  multipartFormData = false,
  options?: {
    signal?: AbortSignal;
    timeout?: number;
    redirectOnForbidden?: boolean;
    responseType?: "json" | "text" | "blob" | "arraybuffer";
  }
): Promise<AxiosResponse<TRes>> {
  const state = store.getState() as RootState;

  const hasRead = !!state.authStore.partner_wise_data?.[0]?.read?.host;

  const useRead = USE_READ && hasRead && !!(Body as any)?.brand;

  let requestBody = omitClientIdForPartner(partner, { ...(Body as any) });

  if (!useRead) {
    delete requestBody.brand;
  }

  try {
    return await withSessionRetry(async () => {
      const freshApi = getApiInstance(
        USE_READ && (Body as any)?.brand && hasRead ? "read" : partner,
        multipartFormData
      );
      return await freshApi.post<TRes>(
        normalizeApiPath(freshApi.defaults.baseURL, URL),
        requestBody,
        {
          signal: options?.signal,
          timeout: options?.timeout,
          responseType: options?.responseType,
        }
      );
    });
  } catch (error) {
    if (isRequestCanceled(error)) throw error;
    const axiosErr = error as AxiosError;
    console.error(axiosErr.response?.data ?? axiosErr.message);

    if (
      shouldHardRedirectToLogin(
        axiosErr.response?.status,
        options?.redirectOnForbidden !== false
      ) &&
      axiosErr.code === "ERR_BAD_REQUEST"
    ) {
      window.location.href = "/login";
    }

    throw axiosErr;
  }
}

/** Trip event APIs (assign/left/reached/start/stop) — preprod for dev logins only. */
export async function PostMojoEventAPI<TRes, TBody = any>(
  URL: string,
  Body: TBody,
): Promise<AxiosResponse<TRes>> {
  const state = store.getState() as RootState;
  const api = axios.create({
    baseURL: getMojoEventApiBaseUrl(state.authStore?.login_username),
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: "",
    },
  });

  try {
    return await api.post<TRes>(URL, Body);
  } catch (error) {
    const axiosErr = error as AxiosError;
    console.error(axiosErr.response?.data ?? axiosErr.message);

    if (
      shouldHardRedirectToLogin(axiosErr.response?.status) &&
      axiosErr.code === "ERR_BAD_REQUEST"
    ) {
      window.location.href = "/login";
    }

    throw axiosErr;
  }
}

/** VIP concierge lives on the Yatra booking API for the environment the user logged into. */
const getVipApiInstance = (multipart = false): AxiosInstance => {
  const state = store.getState() as RootState;
  const pwd = state.authStore.partner_wise_data?.[0] ?? {};
  const baseURL = yatraHostForSession(pwd);
  const token = pwd.yatra?.auth || getYatraProdInvoiceAuth(pwd, state.authStore.login_JWT);

  return axios.create({
    baseURL,
    headers: {
      Accept: "application/json",
      "Content-Type": multipart ? "multipart/form-data" : "application/json",
      Authorization: token ? `Bearer ${token}` : "",
    },
    timeout: 60000,
  });
};

export async function GetVipAPI<TRes>(
  path: string,
  params: Record<string, any> = {}
): Promise<AxiosResponse<TRes>> {
  const api = getVipApiInstance(false);
  try {
    return await api.get<TRes>(normalizeApiPath(api.defaults.baseURL, path), { params });
  } catch (error) {
    const axiosErr = error as AxiosError;
    console.error(axiosErr.response?.data ?? axiosErr.message);
    throw axiosErr;
  }
}

export async function PostVipAPI<TRes, TBody = any>(
  path: string,
  body: TBody
): Promise<AxiosResponse<TRes>> {
  const api = getVipApiInstance(false);
  try {
    return await api.post<TRes>(normalizeApiPath(api.defaults.baseURL, path), body);
  } catch (error) {
    const axiosErr = error as AxiosError;
    console.error(axiosErr.response?.data ?? axiosErr.message);
    throw axiosErr;
  }
}

/*** Generic GET API wrapper */
export async function GetAPI<TRes>(
  partner: string,
  path: string,
  params: Record<string, any> = {},
  options?: { signal?: AbortSignal; skipAuthRedirect?: boolean }
): Promise<AxiosResponse<TRes>> {
  // const api = getApiInstance(partner, false);
  const state = store.getState() as RootState;

  const hasRead = !!state.authStore.partner_wise_data?.[0]?.read?.host;

  const useRead = USE_READ && hasRead && !!params?.brand;

  let requestParams = omitClientIdForPartner(partner, { ...params });

  if (!useRead) {
    delete requestParams.brand;
  }

  try {
    return await withSessionRetry(async () => {
      const freshApi = getApiInstance(
        USE_READ && hasRead && params?.brand ? "read" : partner,
        false
      );
      return await freshApi.get<TRes>(path, {
        params: requestParams,
        signal: options?.signal,
      });
    });
  } catch (error) {
    if (isRequestCanceled(error)) throw error;
    const axiosErr = error as AxiosError;
    if (
      shouldHardRedirectToLogin(
        axiosErr.response?.status,
        !options?.skipAuthRedirect
      ) &&
      axiosErr.code === "ERR_BAD_REQUEST"
    ) {
      window.location.href = "/login";
    }
    throw axiosErr;
  }
}

/*** Generic PUT API wrapper */
export async function PutAPI<TRes, TBody = any>(
  partner: string,
  URL: string,
  Body: TBody,
  multipartFormData = false
): Promise<AxiosResponse<TRes>> {
  try {
    return await withSessionRetry(async () => {
      const api = getApiInstance(partner, multipartFormData);
      return await api.put<TRes>(URL, Body);
    });
  } catch (error) {
    const axiosErr = error as AxiosError;

    if (
      shouldHardRedirectToLogin(axiosErr.response?.status) &&
      axiosErr.code === "ERR_BAD_REQUEST"
    ) {
      window.location.href = "/login";
    }

    throw axiosErr;
  }
}

/*** Generic DELETE API wrapper */
export async function DeleteAPI<TRes, TBody = any>(
  partner: string,
  URL: string,
  Body: TBody,
  multipartFormData = false
): Promise<AxiosResponse<TRes>> {
  try {
    return await withSessionRetry(async () => {
      const api = getApiInstance(partner, multipartFormData);
      return await api.delete<TRes>(URL, {
        data: Body,
      });
    });
  } catch (error) {
    const axiosErr = error as AxiosError;

    if (
      shouldHardRedirectToLogin(axiosErr.response?.status) &&
      axiosErr.code === "ERR_BAD_REQUEST"
    ) {
      window.location.href = "/login";
    }

    throw axiosErr;
  }
}