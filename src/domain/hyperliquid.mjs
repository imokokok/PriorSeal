// Generated from hyperliquid.mts by npm run core:build. Do not edit directly.
import { PriorSealError } from "./errors.mjs";
import { assertOnlyFields } from "../shared/safe-json.mjs";
import { evmAddress, uintString } from "./values.mjs";
const HYPERLIQUID_MAINNET_CHAIN_REF = "hyperliquid:mainnet";
const HYPERLIQUID_TESTNET_CHAIN_REF = "hyperliquid:testnet";
const HYPERLIQUID_SPOT_IOC_PROFILE = "priorseal.execution-profile.hyperliquid-spot-ioc.v1";
const HYPERLIQUID_SPOT_IOC_ACTION = "HYPERLIQUID_SPOT_IOC_ORDER";
const HYPERLIQUID_PERP_IOC_PROFILE = "priorseal.execution-profile.hyperliquid-perp-ioc.v1";
const HYPERLIQUID_PERP_IOC_ACTION = "HYPERLIQUID_PERP_IOC_ORDER";
const HYPERLIQUID_OUTCOME_IOC_PROFILE = "priorseal.execution-profile.hyperliquid-outcome-ioc.v1";
const HYPERLIQUID_OUTCOME_IOC_ACTION = "HYPERLIQUID_OUTCOME_IOC_ORDER";
const HYPERLIQUID_MAX_SPOT_IOC_LIFETIME_MS = 5 * 6e4;
const HYPERLIQUID_OUTCOME_ASSET_ID_MIN = 1e8;
const HYPERLIQUID_TERMINAL_ORDER_STATUSES = [
  "filled",
  "canceled",
  "marginCanceled",
  "vaultWithdrawalCanceled",
  "openInterestCapCanceled",
  "selfTradeCanceled",
  "reduceOnlyCanceled",
  "siblingFilledCanceled",
  "delistedCanceled",
  "liquidatedCanceled",
  "scheduledCancel",
  "rejected",
  "tickRejected",
  "minTradeNtlRejected",
  "perpMarginRejected",
  "reduceOnlyRejected",
  "badAloPxRejected",
  "iocCancelRejected",
  "badTriggerPxRejected",
  "marketOrderNoLiquidityRejected",
  "positionIncreaseAtOpenInterestCapRejected",
  "positionFlipAtOpenInterestCapRejected",
  "tooAggressiveAtOpenInterestCapRejected",
  "openInterestIncreaseRejected",
  "insufficientSpotBalanceRejected",
  "oracleRejected",
  "perpMaxPositionRejected"
];
function normalizeHyperliquidSpotIocOrder(value) {
  const input = assertOnlyFields(value, ["assetId", "isBuy", "limitPrice", "size", "timeInForce", "clientOrderId", "expiresAfter"], "hyperliquidOrder");
  if (!Number.isSafeInteger(input.assetId) || Number(input.assetId) < 1e4 || Number(input.assetId) >= HYPERLIQUID_OUTCOME_ASSET_ID_MIN) throw new PriorSealError("INVALID_HYPERLIQUID_ORDER", "Hyperliquid spot assetId must be a spot-pair integer from 10000 through 99999999");
  if (typeof input.isBuy !== "boolean") throw new PriorSealError("INVALID_HYPERLIQUID_ORDER", "Hyperliquid isBuy must be a boolean");
  if (input.timeInForce !== "Ioc") throw new PriorSealError("INVALID_HYPERLIQUID_ORDER", "Only Hyperliquid IOC orders are supported");
  if (typeof input.clientOrderId !== "string" || !/^0x[0-9a-fA-F]{32}$/.test(input.clientOrderId)) throw new PriorSealError("INVALID_HYPERLIQUID_ORDER", "Hyperliquid clientOrderId must be a 16-byte hex cloid");
  if (!Number.isSafeInteger(input.expiresAfter) || Number(input.expiresAfter) <= 0) throw new PriorSealError("INVALID_HYPERLIQUID_ORDER", "Hyperliquid expiresAfter must be a positive millisecond timestamp");
  return {
    assetId: Number(input.assetId),
    isBuy: input.isBuy,
    limitPrice: decimal(input.limitPrice, "limitPrice"),
    size: positiveDecimal(input.size, "size"),
    timeInForce: "Ioc",
    clientOrderId: input.clientOrderId.toLowerCase(),
    expiresAfter: Number(input.expiresAfter)
  };
}
function normalizeHyperliquidSpotIocExecution(value) {
  const input = assertOnlyFields(value, ["assetId", "isBuy", "limitPrice", "size", "timeInForce", "clientOrderId", "expiresAfter", "orderId", "orderStatus", "filledSize", "averagePrice", "fee", "statusTimestamp"], "hyperliquidExecution");
  const order = normalizeHyperliquidSpotIocOrder({
    assetId: input.assetId,
    isBuy: input.isBuy,
    limitPrice: input.limitPrice,
    size: input.size,
    timeInForce: input.timeInForce,
    clientOrderId: input.clientOrderId,
    expiresAfter: input.expiresAfter
  });
  if (!/^(0|[1-9][0-9]*)$/.test(String(input.orderId ?? ""))) throw new PriorSealError("INVALID_HYPERLIQUID_EXECUTION", "Hyperliquid orderId must be an unsigned integer");
  const disposition = hyperliquidTerminalDisposition(input.orderStatus);
  if (!disposition) throw new PriorSealError("INVALID_HYPERLIQUID_EXECUTION", "Hyperliquid orderStatus is not terminal");
  if (!Number.isSafeInteger(input.statusTimestamp) || Number(input.statusTimestamp) <= 0) throw new PriorSealError("INVALID_HYPERLIQUID_EXECUTION", "Hyperliquid statusTimestamp must be a positive millisecond timestamp");
  const filledSize = decimal(input.filledSize, "filledSize");
  const averagePrice = input.averagePrice === null ? null : positiveDecimal(input.averagePrice, "averagePrice");
  const fee = input.fee === null ? null : decimal(input.fee, "fee");
  if (compareDecimal(filledSize, order.size) > 0) throw new PriorSealError("INVALID_HYPERLIQUID_EXECUTION", "Hyperliquid filledSize exceeds the authorized order size");
  if (disposition === "FILLED" && compareDecimal(filledSize, order.size) !== 0) throw new PriorSealError("INVALID_HYPERLIQUID_EXECUTION", "A filled Hyperliquid order requires complete fill evidence");
  if (disposition === "REJECTED" && compareDecimal(filledSize, "0") !== 0) throw new PriorSealError("INVALID_HYPERLIQUID_EXECUTION", "A rejected Hyperliquid order cannot have fills");
  if (compareDecimal(filledSize, "0") === 0 && averagePrice !== null) throw new PriorSealError("INVALID_HYPERLIQUID_EXECUTION", "A zero-fill order cannot have an average price");
  if (compareDecimal(filledSize, "0") > 0 && averagePrice === null) throw new PriorSealError("INVALID_HYPERLIQUID_EXECUTION", "A nonzero fill requires an average price");
  if (averagePrice !== null && (order.isBuy ? compareDecimal(averagePrice, order.limitPrice) > 0 : compareDecimal(averagePrice, order.limitPrice) < 0)) throw new PriorSealError("INVALID_HYPERLIQUID_EXECUTION", "Hyperliquid fill price exceeds the authorized IOC limit");
  return { ...order, orderId: String(input.orderId), orderStatus: input.orderStatus, filledSize, averagePrice, fee, statusTimestamp: Number(input.statusTimestamp) };
}
function normalizeHyperliquidPerpIocOrder(value) {
  const input = assertOnlyFields(value, ["assetId", "isBuy", "limitPrice", "size", "timeInForce", "clientOrderId", "expiresAfter", "marketKind", "coin", "dex", "dexIndex", "marketIndex"], "hyperliquidPerpOrder");
  if (input.marketKind !== "perp" || !Number.isSafeInteger(input.assetId) || Number(input.assetId) < 0 || Number(input.assetId) >= HYPERLIQUID_OUTCOME_ASSET_ID_MIN) throw new PriorSealError("INVALID_HYPERLIQUID_ORDER", "Hyperliquid perp assetId must be an integer below the outcome asset range");
  const coin = typeof input.coin === "string" ? input.coin.trim() : "";
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(coin)) throw new PriorSealError("INVALID_HYPERLIQUID_ORDER", "Hyperliquid perp coin must be a bounded symbol or DEX:COIN name");
  let dex;
  let dexIndex;
  let marketIndex;
  if (input.dex !== void 0) {
    if (typeof input.dex !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/.test(input.dex) || !coin.startsWith(`${input.dex}:`)) throw new PriorSealError("INVALID_HYPERLIQUID_ORDER", "HIP-3 dex must match the DEX prefix in coin");
    dex = input.dex;
    if (!Number.isSafeInteger(input.dexIndex) || Number(input.dexIndex) < 1 || Number(input.dexIndex) >= 1e4 || !Number.isSafeInteger(input.marketIndex) || Number(input.marketIndex) < 0 || Number(input.marketIndex) >= 1e4) throw new PriorSealError("INVALID_HYPERLIQUID_ORDER", "HIP-3 order requires bounded DEX and market indexes");
    dexIndex = Number(input.dexIndex);
    marketIndex = Number(input.marketIndex);
  } else if (coin.includes(":")) {
    throw new PriorSealError("INVALID_HYPERLIQUID_ORDER", "A DEX-qualified coin requires an explicit dex");
  } else if (input.dexIndex !== void 0 || input.marketIndex !== void 0) {
    throw new PriorSealError("INVALID_HYPERLIQUID_ORDER", "DEX and market indexes require an explicit HIP-3 dex");
  }
  const common = normalizeCommonIocOrder(input);
  if (common.assetId >= 1e5 && !dex) throw new PriorSealError("INVALID_HYPERLIQUID_ORDER", "Builder-deployed perp asset ids require a reviewed dex identity");
  if (dex && common.assetId !== 1e5 + dexIndex * 1e4 + marketIndex) throw new PriorSealError("INVALID_HYPERLIQUID_ORDER", "HIP-3 assetId does not match its DEX and market indexes");
  if (compareDecimal(common.limitPrice, "0") <= 0) throw new PriorSealError("INVALID_HYPERLIQUID_ORDER", "Hyperliquid perp limitPrice must be positive");
  return { ...common, marketKind: "perp", coin, ...dex ? { dex, dexIndex, marketIndex } : {} };
}
function normalizeHyperliquidOutcomeIocOrder(value) {
  const input = assertOnlyFields(value, ["assetId", "isBuy", "limitPrice", "size", "timeInForce", "clientOrderId", "expiresAfter", "marketKind", "outcomeId", "side"], "hyperliquidOutcomeOrder");
  if (input.marketKind !== "outcome" || !Number.isSafeInteger(input.outcomeId) || Number(input.outcomeId) <= 0 || Number(input.outcomeId) > 1e9 || input.side !== 0 && input.side !== 1) throw new PriorSealError("INVALID_HYPERLIQUID_ORDER", "Hyperliquid outcome metadata is invalid");
  const assetId = HYPERLIQUID_OUTCOME_ASSET_ID_MIN + 10 * Number(input.outcomeId) + Number(input.side);
  if (input.assetId !== assetId) throw new PriorSealError("INVALID_HYPERLIQUID_ORDER", "Hyperliquid outcome assetId does not match outcome and side");
  const common = normalizeCommonIocOrder(input, Number.MAX_SAFE_INTEGER, HYPERLIQUID_OUTCOME_ASSET_ID_MIN);
  if (compareDecimal(common.limitPrice, "0") <= 0 || compareDecimal(common.limitPrice, "1") > 0) throw new PriorSealError("INVALID_HYPERLIQUID_ORDER", "Hyperliquid outcome limitPrice must be greater than zero and at most one");
  return { ...common, marketKind: "outcome", outcomeId: Number(input.outcomeId), side: input.side };
}
function normalizeCommonIocOrder(input, maximumAssetId = HYPERLIQUID_OUTCOME_ASSET_ID_MIN, minimumAssetId = 0) {
  if (!Number.isSafeInteger(input.assetId) || Number(input.assetId) < minimumAssetId || Number(input.assetId) >= maximumAssetId) throw new PriorSealError("INVALID_HYPERLIQUID_ORDER", "Hyperliquid assetId is outside the supported Core range");
  if (typeof input.isBuy !== "boolean") throw new PriorSealError("INVALID_HYPERLIQUID_ORDER", "Hyperliquid isBuy must be a boolean");
  if (input.timeInForce !== "Ioc") throw new PriorSealError("INVALID_HYPERLIQUID_ORDER", "Only Hyperliquid IOC orders are supported");
  if (typeof input.clientOrderId !== "string" || !/^0x[0-9a-fA-F]{32}$/.test(input.clientOrderId)) throw new PriorSealError("INVALID_HYPERLIQUID_ORDER", "Hyperliquid clientOrderId must be a 16-byte hex cloid");
  if (!Number.isSafeInteger(input.expiresAfter) || Number(input.expiresAfter) <= 0) throw new PriorSealError("INVALID_HYPERLIQUID_ORDER", "Hyperliquid expiresAfter must be a positive millisecond timestamp");
  return { assetId: Number(input.assetId), isBuy: input.isBuy, limitPrice: decimal(input.limitPrice, "limitPrice"), size: positiveDecimal(input.size, "size"), timeInForce: "Ioc", clientOrderId: input.clientOrderId.toLowerCase(), expiresAfter: Number(input.expiresAfter) };
}
function normalizeHyperliquidIocOrder(value, profile) {
  if (profile === HYPERLIQUID_SPOT_IOC_PROFILE) return normalizeHyperliquidSpotIocOrder(value);
  if (profile === HYPERLIQUID_PERP_IOC_PROFILE) return normalizeHyperliquidPerpIocOrder(value);
  if (profile === HYPERLIQUID_OUTCOME_IOC_PROFILE) return normalizeHyperliquidOutcomeIocOrder(value);
  throw new PriorSealError("INVALID_HYPERLIQUID_ORDER", "Unsupported Hyperliquid execution profile");
}
function isHyperliquidIocProfile(profile) {
  return profile === HYPERLIQUID_SPOT_IOC_PROFILE || profile === HYPERLIQUID_PERP_IOC_PROFILE || profile === HYPERLIQUID_OUTCOME_IOC_PROFILE;
}
function normalizeHyperliquidIocExecution(value, profile) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new PriorSealError("INVALID_HYPERLIQUID_EXECUTION", "Hyperliquid execution must be an object");
  const input = value;
  const orderInput = { assetId: input.assetId, isBuy: input.isBuy, limitPrice: input.limitPrice, size: input.size, timeInForce: input.timeInForce, clientOrderId: input.clientOrderId, expiresAfter: input.expiresAfter, ...input.marketKind !== void 0 ? { marketKind: input.marketKind } : {}, ...input.coin !== void 0 ? { coin: input.coin } : {}, ...input.dex !== void 0 ? { dex: input.dex } : {}, ...input.dexIndex !== void 0 ? { dexIndex: input.dexIndex } : {}, ...input.marketIndex !== void 0 ? { marketIndex: input.marketIndex } : {}, ...input.outcomeId !== void 0 ? { outcomeId: input.outcomeId } : {}, ...input.side !== void 0 ? { side: input.side } : {} };
  const order = normalizeHyperliquidIocOrder(orderInput, profile);
  const common = normalizeHyperliquidSpotIocExecution({ assetId: 1e4, isBuy: input.isBuy, limitPrice: input.limitPrice, size: input.size, timeInForce: input.timeInForce, clientOrderId: input.clientOrderId, expiresAfter: input.expiresAfter, orderId: input.orderId, orderStatus: input.orderStatus, filledSize: input.filledSize, averagePrice: input.averagePrice, fee: input.fee, statusTimestamp: input.statusTimestamp });
  return { ...common, ...order };
}
function hyperliquidIocCoin(order) {
  if ("marketKind" in order && order.marketKind === "perp") return order.coin;
  if ("marketKind" in order && order.marketKind === "outcome") return `#${10 * order.outcomeId + order.side}`;
  return `@${order.assetId - 1e4}`;
}
function hyperliquidTerminalDisposition(value) {
  if (value === "filled") return "FILLED";
  if (typeof value !== "string" || !HYPERLIQUID_TERMINAL_ORDER_STATUSES.includes(value)) return null;
  return value.endsWith("Rejected") || value === "rejected" ? "REJECTED" : "CANCELED";
}
function normalizeHyperliquidInfoObservationEvidence(value) {
  const input = assertOnlyFields(value, ["schema", "endpointHash", "orderStatusRequestHash", "orderStatusResponseHash", "fillRequestHashes", "fillResponseHashes", "fillPageCount", "fillResponseCount", "relevantFillCount", "fillsComplete", "observedAtMillis"], "hyperliquidInfoObservation");
  const hash = (field) => {
    if (typeof input[field] !== "string" || !/^[0-9a-f]{64}$/.test(input[field])) throw new PriorSealError("INVALID_HYPERLIQUID_EVIDENCE", `Hyperliquid ${field} must be a SHA-256 digest`);
    return input[field];
  };
  const hashes = (field) => {
    if (!Array.isArray(input[field]) || input[field].length > 100 || input[field].some((item) => typeof item !== "string" || !/^[0-9a-f]{64}$/.test(item))) throw new PriorSealError("INVALID_HYPERLIQUID_EVIDENCE", `Hyperliquid ${field} must be a bounded digest array`);
    return input[field];
  };
  const count = (field) => {
    if (!Number.isSafeInteger(input[field]) || Number(input[field]) < 0 || Number(input[field]) > 1e6) throw new PriorSealError("INVALID_HYPERLIQUID_EVIDENCE", `Hyperliquid ${field} must be a bounded non-negative integer`);
    return Number(input[field]);
  };
  if (input.schema !== "priorseal.hyperliquid-info-observation.v1") throw new PriorSealError("INVALID_HYPERLIQUID_EVIDENCE", "Unsupported Hyperliquid Info observation evidence schema");
  if (typeof input.fillsComplete !== "boolean") throw new PriorSealError("INVALID_HYPERLIQUID_EVIDENCE", "Hyperliquid fillsComplete must be a boolean");
  if (!Number.isSafeInteger(input.observedAtMillis) || Number(input.observedAtMillis) <= 0) throw new PriorSealError("INVALID_HYPERLIQUID_EVIDENCE", "Hyperliquid observedAtMillis must be a positive millisecond timestamp");
  const fillRequestHashes = hashes("fillRequestHashes");
  const fillResponseHashes = hashes("fillResponseHashes");
  const fillPageCount = count("fillPageCount");
  if (fillRequestHashes.length !== fillResponseHashes.length || fillPageCount !== fillRequestHashes.length) throw new PriorSealError("INVALID_HYPERLIQUID_EVIDENCE", "Hyperliquid fill evidence page counts do not agree");
  return { schema: "priorseal.hyperliquid-info-observation.v1", endpointHash: hash("endpointHash"), orderStatusRequestHash: hash("orderStatusRequestHash"), orderStatusResponseHash: hash("orderStatusResponseHash"), fillRequestHashes, fillResponseHashes, fillPageCount, fillResponseCount: count("fillResponseCount"), relevantFillCount: count("relevantFillCount"), fillsComplete: input.fillsComplete, observedAtMillis: Number(input.observedAtMillis) };
}
function hyperliquidSpotAssetId(asset) {
  const match = /^hyperliquid:mainnet\/spot:([1-9][0-9]*)$/.exec(asset);
  if (!match || Number(match[1]) < 1e4 || Number(match[1]) >= HYPERLIQUID_OUTCOME_ASSET_ID_MIN || !Number.isSafeInteger(Number(match[1]))) throw new PriorSealError("INVALID_ASSET", "asset must be hyperliquid:mainnet/spot:<assetId>");
  return Number(match[1]);
}
function isHyperliquidCloid(value) {
  return typeof value === "string" && /^0x[0-9a-fA-F]{32}$/.test(value);
}
function hyperliquidCloidReservation(intent) {
  if (!isHyperliquidIocProfile(intent.executionProfile) || intent.chainRef !== HYPERLIQUID_MAINNET_CHAIN_REF && intent.chainRef !== HYPERLIQUID_TESTNET_CHAIN_REF || typeof intent.sender !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(intent.sender) || !isHyperliquidCloid(intent.hyperliquidOrder?.clientOrderId)) return null;
  return { networkRef: intent.chainRef, account: intent.sender.toLowerCase(), clientOrderId: intent.hyperliquidOrder.clientOrderId.toLowerCase() };
}
function sameHyperliquidIocOrder(expected, observed) {
  if (!expected || !observed || expected.assetId !== observed.assetId || expected.isBuy !== observed.isBuy || expected.limitPrice !== observed.limitPrice || expected.size !== observed.size || expected.timeInForce !== observed.timeInForce || expected.clientOrderId !== observed.clientOrderId || expected.expiresAfter !== observed.expiresAfter) return false;
  if ("marketKind" in expected) {
    if (!("marketKind" in observed) || expected.marketKind !== observed.marketKind) return false;
    if (expected.marketKind === "perp") return observed.marketKind === "perp" && expected.coin === observed.coin && expected.dex === observed.dex && expected.dexIndex === observed.dexIndex && expected.marketIndex === observed.marketIndex;
    return observed.marketKind === "outcome" && expected.outcomeId === observed.outcomeId && expected.side === observed.side;
  }
  return !("marketKind" in observed);
}
function sameHyperliquidSpotIocOrder(expected, observed) {
  return Boolean(expected && observed && expected.assetId === observed.assetId && expected.isBuy === observed.isBuy && expected.limitPrice === observed.limitPrice && expected.size === observed.size && expected.timeInForce === observed.timeInForce && expected.clientOrderId === observed.clientOrderId && expected.expiresAfter === observed.expiresAfter);
}
function normalizeHyperliquidAccount(value, field) {
  return evmAddress(value, field);
}
function normalizeHyperliquidNonce(value) {
  const nonce = uintString(value, "nonce");
  if (BigInt(nonce) < 1000000000000n || BigInt(nonce) > BigInt(Number.MAX_SAFE_INTEGER)) throw new PriorSealError("INVALID_HYPERLIQUID_ORDER", "Hyperliquid nonce must be a safe millisecond timestamp");
  return nonce;
}
function positiveDecimal(value, field) {
  const normalized = decimal(value, field);
  if (compareDecimal(normalized, "0") <= 0) throw new PriorSealError("INVALID_HYPERLIQUID_ORDER", `Hyperliquid ${field} must be positive`);
  return normalized;
}
function decimal(value, field) {
  if (typeof value !== "string" || !/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,18})?$/.test(value)) throw new PriorSealError("INVALID_HYPERLIQUID_ORDER", `Hyperliquid ${field} must be a non-negative decimal string with at most 18 decimals`);
  const [whole, fraction = ""] = value.split(".");
  const trimmed = fraction.replace(/0+$/, "");
  return trimmed ? `${whole}.${trimmed}` : whole;
}
function compareDecimal(left, right) {
  const [leftWhole, leftFraction = ""] = left.split(".");
  const [rightWhole, rightFraction = ""] = right.split(".");
  const scale = Math.max(leftFraction.length, rightFraction.length);
  const factor = 10n ** BigInt(scale);
  const asInteger = (whole, fraction) => BigInt(whole) * factor + BigInt((fraction + "0".repeat(scale)).slice(0, scale) || "0");
  const difference = asInteger(leftWhole, leftFraction) - asInteger(rightWhole, rightFraction);
  return difference === 0n ? 0 : difference < 0n ? -1 : 1;
}
export {
  HYPERLIQUID_MAINNET_CHAIN_REF,
  HYPERLIQUID_MAX_SPOT_IOC_LIFETIME_MS,
  HYPERLIQUID_OUTCOME_ASSET_ID_MIN,
  HYPERLIQUID_OUTCOME_IOC_ACTION,
  HYPERLIQUID_OUTCOME_IOC_PROFILE,
  HYPERLIQUID_PERP_IOC_ACTION,
  HYPERLIQUID_PERP_IOC_PROFILE,
  HYPERLIQUID_SPOT_IOC_ACTION,
  HYPERLIQUID_SPOT_IOC_PROFILE,
  HYPERLIQUID_TERMINAL_ORDER_STATUSES,
  HYPERLIQUID_TESTNET_CHAIN_REF,
  hyperliquidCloidReservation,
  hyperliquidIocCoin,
  hyperliquidSpotAssetId,
  hyperliquidTerminalDisposition,
  isHyperliquidCloid,
  isHyperliquidIocProfile,
  normalizeHyperliquidAccount,
  normalizeHyperliquidInfoObservationEvidence,
  normalizeHyperliquidIocExecution,
  normalizeHyperliquidIocOrder,
  normalizeHyperliquidNonce,
  normalizeHyperliquidOutcomeIocOrder,
  normalizeHyperliquidPerpIocOrder,
  normalizeHyperliquidSpotIocExecution,
  normalizeHyperliquidSpotIocOrder,
  sameHyperliquidIocOrder,
  sameHyperliquidSpotIocOrder
};
