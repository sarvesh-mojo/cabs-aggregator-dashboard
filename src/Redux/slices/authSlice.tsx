import { createSlice, PayloadAction } from "@reduxjs/toolkit";

interface LoginPayload {
  jwtToken: string;
  partner: any[];
  type: string;
  data: any[];
  user_rights: string;
  cabPartner?: string;
  username?: string;
  /** Epoch ms when aggregator JWT expires (from login/refresh). */
  tokenExpiresAt?: number | null;
}

interface AuthTokensPayload {
  jwtToken: string;
  viaVipToken?: string | null;
  tokenExpiresAt?: number | null;
}

interface AuthState {
  is_login: boolean;
  login_JWT: string;
  login_partners: any[];
  login_type: string;
  partner_wise_data: any[];
  user_rights: string;
  logsPartner: string;
  login_username: string;
  tokenExpiresAt: number | null;
}

const initialState: AuthState = {
  is_login: false,
  login_JWT: "",
  login_partners: [],
  login_type: "",
  partner_wise_data: [],
  user_rights: "",
  logsPartner: "",
  login_username: "",
  tokenExpiresAt: null,
};

function applyPartnerAuth(
  partnerWise: any[],
  viaVipToken: string | null | undefined
) {
  if (!viaVipToken || !Array.isArray(partnerWise) || !partnerWise[0]) {
    return partnerWise;
  }
  const root = { ...partnerWise[0] };
  for (const key of Object.keys(root)) {
    const entry = root[key];
    if (entry && typeof entry === "object") {
      root[key] = { ...entry, auth: viaVipToken };
    }
  }
  return [root];
}

export const authSlice = createSlice({
  name: "Auth_Slice",
  initialState,
  reducers: {
    saveLoginInfo: (state, action: PayloadAction<LoginPayload>) => {
      state.is_login = true;
      state.login_JWT = action.payload.jwtToken;
      state.login_partners = action.payload.partner;
      state.login_type = action.payload.type;
      state.tokenExpiresAt =
        typeof action.payload.tokenExpiresAt === "number"
          ? action.payload.tokenExpiresAt
          : null;

      if (
        action.payload?.cabPartner &&
        action.payload?.cabPartner !== "null"
      ) {
        state.logsPartner = action.payload.cabPartner;
      }

      if (action.payload.username) {
        state.login_username = action.payload.username.trim();
      }

      const dataCopy = { ...action.payload.data[0] };

      if (action.payload.partner.includes("bac") && dataCopy["bac"]) {
        const bacData = dataCopy["bac"];

        dataCopy["bac_agent"] = { ...bacData, domain: "AGENT" };
        dataCopy["bac_mb"] = { ...bacData, domain: "BAC" };
        dataCopy["bac_yatra"] = { ...bacData, domain: "YATRA" };
        dataCopy["bac_corp"] = { ...bacData, domain: "CORP" };
        dataCopy["bac_swiggy"] = { ...bacData, createdBy: "swiggy-ops" };
        dataCopy["bac_agentic_chat_dev"] = {
          ...bacData,
          domain: "AGENTIC_CHAT_DEV",
        };
        dataCopy["bac_agentic_chat"] = { ...bacData, domain: "AGENTIC_CHAT" };
      }

      state.partner_wise_data = [dataCopy];

      const initiatePartner = action?.payload?.partner[0];
      state.user_rights =
        action.payload.data[0]?.[initiatePartner]?.user_rights;
    },

    updateAuthTokens: (state, action: PayloadAction<AuthTokensPayload>) => {
      state.login_JWT = action.payload.jwtToken;
      if (typeof action.payload.tokenExpiresAt === "number") {
        state.tokenExpiresAt = action.payload.tokenExpiresAt;
      }
      if (action.payload.viaVipToken) {
        state.partner_wise_data = applyPartnerAuth(
          state.partner_wise_data,
          action.payload.viaVipToken
        );
      }
    },

    logoutUser: () => initialState,
  },
});

export const { saveLoginInfo, updateAuthTokens, logoutUser } =
  authSlice.actions;
export default authSlice.reducer;
