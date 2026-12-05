
import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

const BASE = "https://www.rikstoto.no";
const OSLO = "Europe/Oslo";
const LOOKAHEAD_DAYS = 7;

type Json = any;

const requiredEnv = (name: string): string => {
  const value = Bun.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
};

const s3 = new S3Client({
  endpoint: requiredEnv("V75_S3_ENDPOINT"),
  region: requiredEnv("V75_S3_REGION"),
  credentials: {
    accessKeyId: requiredEnv("V75_S3_ACCESS_KEY_ID"),
    secretAccessKey: requiredEnv("V75_S3_SECRET_ACCESS_KEY"),
  },
  forcePathStyle: true,
});

const bucket = requiredEnv("V75_S3_BUCKET");

const now = new Date();
let capturedAt = now.toISOString();
const osloParts = new Intl.DateTimeFormat("en-CA", {
  timeZone: OSLO,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
}).formatToParts(now);

const part = (type: string) =>
  osloParts.find((row) => row.type === type)?.value ?? "";

let localDate = `${part("year")}-${part("month")}-${part("day")}`;
const localTime = `${part("hour")}:${part("minute")}:${part("second")}`;
let localDateTime = `${localDate}T${localTime}`;
const localMinute = Number(part("minute"));
let stamp = capturedAt
  .replace(/[-:]/g, "")
  .replace(/\.\d{3}Z$/, "Z");

const textEncoder = new TextEncoder();

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    textEncoder.encode(text),
  );
  return Array.from(new Uint8Array(digest))
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}

async function putText(
  key: string,
  body: string,
  contentType = "application/json",
): Promise<void> {
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
    }),
  );
}

async function putJson(key: string, payload: Json): Promise<void> {
  await putText(
    key,
    JSON.stringify(payload, null, 2) + "\n",
  );
}

// Retry only explicitly transient S3 read failures; writes retain existing semantics.
async function retryRead<T>(operation: () => Promise<T>, wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try { return await operation(); }
    catch (error: any) {
      const code = String(error?.name ?? "");
      if (attempt >= 3 || code !== "RequestCanceled") throw error;
      console.warn("STATUS: S3_READ_RETRY", attempt);
      await wait(1000 * 2 ** (attempt - 1));
    }
  }
}

async function getJson(key: string): Promise<Json | null> {
  try {
    const response = await retryRead(() => s3.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: key,
      }),
    ));
    if (!response.Body) return null;
    return JSON.parse(await response.Body.transformToString());
  } catch (error: any) {
    const status =
      error?.$metadata?.httpStatusCode ??
      error?.statusCode ??
      null;
    const name = String(error?.name ?? "");
    if (status === 404 || name === "NoSuchKey") return null;
    throw error;
  }
}

// Bounded retry for read-only HTTP requests; never interpret errors as empty data.
async function retryHttp(operation: () => Promise<Response>, wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    let response: Response;
    try { response = await operation(); }
    catch (error: any) {
      if (attempt >= 3 || !["TypeError", "TimeoutError", "AbortError"].includes(error?.name)) throw error;
      await wait(1000 * 2 ** (attempt - 1));
      continue;
    }
    if (attempt >= 3 || ![429, 500, 502, 503, 504].includes(response.status)) return response;
    const header = response.headers.get("Retry-After");
    const seconds = header === null ? NaN : Number(header);
    const delay = header === null ? NaN : Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
    // Do not retry earlier than requested; defer long waits to the next cron.
    if (Number.isFinite(delay) && delay > 30000) return response;
    await response.body?.cancel();
    await wait(Math.max(1000 * 2 ** (attempt - 1), Number.isFinite(delay) ? delay : 0));
  }
}

// Conditional S3 update: never shorten a concurrent provider cooldown.
async function extendCooldown(key: string, payload: Json): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    let etag: string | undefined;
    let existing: Json = null;
    try {
      const result = await retryRead(() => s3.send(new GetObjectCommand({Bucket: bucket, Key: key})));
      etag = result.ETag;
      if (!etag || !result.Body) throw new Error("Missing cooldown object version");
      existing = JSON.parse(await result.Body.transformToString());
      const previous = Date.parse(existing?.notBefore ?? "");
      if (!Number.isFinite(previous)) throw new Error("Invalid HTTP cooldown state");
      if (previous >= Date.parse(payload.notBefore)) return;
    } catch (error: any) {
      if (error?.$metadata?.httpStatusCode !== 404 && error?.name !== "NoSuchKey") throw error;
    }
    try {
      await s3.send(new PutObjectCommand({
        Bucket: bucket, Key: key, Body: JSON.stringify(payload),
        ContentType: "application/json",
        ...(etag ? {IfMatch: etag} : {IfNoneMatch: "*"}),
      }));
      return;
    } catch (error: any) {
      if (![409, 412].includes(error?.$metadata?.httpStatusCode) || attempt === 4) throw error;
    }
  }
}

// Persist provider cooldown separately from calendar and capture state.
async function persistentHttp(operation: () => Promise<Response>, read = getJson, write = extendCooldown, clock = Date.now, stop = () => process.exit(0), retry = retryHttp): Promise<Response> {
  const key = "state/http-cooldown/market.json";
  const prior = await read(key);
  const until = prior === null ? 0 : Date.parse(prior.notBefore ?? "");
  if (!Number.isFinite(until)) throw new Error("Invalid HTTP cooldown state");
  if (until > clock()) {
    console.log("STATUS: HTTP_COOLDOWN_ACTIVE", key, prior.notBefore);
    stop();
    throw new Error("Cooldown stop returned");
  }
  const response = await retry(operation);
  if ([429, 503].includes(response.status)) {
    const header = response.headers.get("Retry-After");
    const nowMs = clock();
    const deadline = header === null ? NaN : /^\d+$/.test(header.trim()) ? nowMs + Number(header) * 1000 : Date.parse(header);
    if (Number.isFinite(deadline) && deadline > nowMs && deadline <= 8640000000000000) {
      const notBefore = new Date(deadline).toISOString();
      await write(key, {schemaVersion: "1.0", notBefore, httpStatus: response.status});
      console.log("STATUS: HTTP_COOLDOWN_SAVED", key, notBefore);
      await response.body?.cancel();
      stop();
      throw new Error("Cooldown stop returned");
    }
  }
  return response;
}

async function getApi(path: string): Promise<{
  status: number;
  text: string;
  json: Json;
}> {
  const response = await persistentHttp(() => fetch(BASE + path, {
    signal: AbortSignal.timeout(15000),
    headers: {
      Accept: "application/json",
      "Accept-Language": "nb-NO,nb;q=0.9",
      Referer: BASE + "/",
      "User-Agent":
        "Mozilla/5.0 (compatible; V75MarketCollector/2.0)",
    },
  }));

  const text = await response.text();
  let json: Json;

  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(
      `Non-JSON response from ${path}: HTTP ${response.status}`,
    );
  }

  console.log(`${response.status}  ${path}`);

  if (!response.ok) {
    throw new Error(
      `GET failed: HTTP ${response.status} ${path}`,
    );
  }

  return {
    status: response.status,
    text,
    json,
  };
}

function unwrap(payload: Json): Json {
  if (
    payload &&
    typeof payload === "object" &&
    !Array.isArray(payload) &&
    payload.success === true &&
    Object.prototype.hasOwnProperty.call(payload, "result")
  ) {
    return payload.result;
  }

  return payload;
}

function addDays(dateText: string, days: number): string {
  const date = new Date(dateText + "T12:00:00Z");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function withOsloOffset(
  localDateTime: string | null,
): string | null {
  if (
    typeof localDateTime !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(localDateTime)
  ) {
    return localDateTime;
  }

  const probe = new Date(localDateTime + "Z");

  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: OSLO,
    timeZoneName: "longOffset",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(probe);

  const zoneName =
    parts.find((row) => row.type === "timeZoneName")?.value ??
    "GMT+00:00";

  const match = zoneName.match(/^GMT([+-]\d{2}:\d{2})$/);

  if (!match) {
    throw new Error(
      `Unable to derive Europe/Oslo offset for ${localDateTime}: ${zoneName}`,
    );
  }

  return localDateTime + match[1];
}

function raceDateFromKey(key: string): string | null {
  const match = key.match(/(\d{4}-\d{2}-\d{2})$/);
  return match ? match[1] : null;
}

function raceNumberFromKey(raceKey: string): number {
  const parts = raceKey.split("#");
  return Number(parts[parts.length - 1]);
}

function numericRaceNumbers(pool: Json): number[] {
  if (Array.isArray(pool?.raceNumbers)) {
    return pool.raceNumbers
      .map((value: Json) => Number(value))
      .filter((value: number) => Number.isFinite(value));
  }

  if (Array.isArray(pool?.races)) {
    return pool.races
      .filter((value: Json) => typeof value === "string")
      .map((value: string) => raceNumberFromKey(value))
      .filter((value: number) => Number.isFinite(value));
  }

  return [];
}

function raceStartTime(raceDay: Json, raceNumber: number): string | null {
  const races = Array.isArray(raceDay?.races)
    ? raceDay.races
    : [];

  const race = races.find(
    (row: Json) => Number(row?.raceNumber) === raceNumber,
  );

  return typeof race?.startTime === "string"
    ? race.startTime
    : null;
}

function extractMeetings(payload: Json): Json[] {
  const root = unwrap(payload);

  if (!Array.isArray(root)) {
    throw new Error("Unexpected race-day response shape");
  }

  const raceDays = root.flatMap((group: Json) => {
    if (Array.isArray(group?.raceDays)) {
      return group.raceDays;
    }

    if (
      group &&
      typeof group === "object" &&
      (
        typeof group?.raceDay === "string" ||
        typeof group?.raceDayKey === "string"
      )
    ) {
      return [group];
    }

    throw new Error("Unexpected race-day group shape");
  });

  const meetings: Json[] = [];

  for (const raceDay of raceDays) {
    if (!raceDay || typeof raceDay.countryIsoCode !== "string" || typeof raceDay.isDomestic !== "boolean" || !Array.isArray(raceDay.pools)) {
      throw new Error("Incomplete race-day calendar entry");
    }
    if (
      raceDay?.countryIsoCode !== "NO" ||
      raceDay?.isDomestic !== true
    ) {
      continue;
    }

    const raceDayKey =
      raceDay?.raceDay ??
      raceDay?.raceDayKey ??
      null;

    if (typeof raceDayKey !== "string" || !raceDayKey) {
      throw new Error("Missing domestic race-day identity");
    }

    for (const pool of raceDay?.pools ?? []) {
      if (!pool || typeof pool.product !== "string" || !pool.product) {
        throw new Error("Invalid domestic pool identity");
      }
      if (pool.product !== "V75") continue;

      const raceNumbers = numericRaceNumbers(pool);

      if (raceNumbers.length !== 7 || new Set(raceNumbers).size !== 7 ||
          raceNumbers.some(n => !Number.isInteger(n) || n <= 0)) {
        throw new Error("Invalid domestic V75 race numbers");
      }

      const sortedRaceNumbers = [...raceNumbers].sort(
        (a, b) => a - b,
      );

      const firstRaceNumber =
        Number.isFinite(Number(pool?.raceNumber)) &&
        Number(pool?.raceNumber) > 0
          ? Number(pool.raceNumber)
          : sortedRaceNumbers[0];

      const raceKeys =
        Array.isArray(pool?.races) &&
        pool.races.length === 7 &&
        pool.races.every(
          (value: Json) => typeof value === "string",
        )
          ? pool.races
          : sortedRaceNumbers.map(
              (number: number) => `${raceDayKey}#${number}`,
            );

      const singleTrack =
        pool?.isMultiTrack !== true &&
        raceKeys.every(
          (key: string) =>
            key.startsWith(raceDayKey + "#"),
        );

      const raceStartTimesLocal = Object.fromEntries(
        sortedRaceNumbers.map(
          (number: number) => [
            String(number),
            raceStartTime(raceDay, number),
          ],
        ),
      );

      const raceStartTimes = Object.fromEntries(
        Object.entries(raceStartTimesLocal).map(
          ([number, value]) => [
            number,
            withOsloOffset(
              typeof value === "string"
                ? value
                : null,
            ),
          ],
        ),
      );

      const startTimeLocal =
        raceStartTimesLocal[String(firstRaceNumber)] ??
        null;

      const startTime =
        raceStartTimes[String(firstRaceNumber)] ??
        null;

      meetings.push({
        raceDayKey,
        raceDayName: raceDay?.raceDayName ?? null,
        trackCode: raceDay?.trackCode ?? null,
        bettingTrackCode: raceDay?.bettingTrackCode ?? null,
        sportType: raceDay?.sportType ?? null,
        countryIsoCode: raceDay?.countryIsoCode ?? null,
        isDomestic: raceDay?.isDomestic ?? null,
        progressStatus: raceDay?.progressStatus ?? null,
        raceDayStartTime: raceDay?.startTime ?? null,
        poolKey: pool?.poolKey ?? null,
        isMultiTrack: pool?.isMultiTrack ?? null,
        singleTrack,
        raceKeys,
        raceNumbers: sortedRaceNumbers,
        firstRaceNumber,
        raceStartTimesLocal,
        raceStartTimes,
        startTimeLocal,
        startTime,
        raceDate:
          raceDateFromKey(raceDayKey) ??
          (
            typeof startTime === "string"
              ? startTime.slice(0, 10)
              : null
          ),
      });
    }
  }

  return meetings.sort((a, b) =>
    String(a.raceDate ?? "").localeCompare(
      String(b.raceDate ?? ""),
    ) ||
    String(a.startTime ?? "").localeCompare(
      String(b.startTime ?? ""),
    ),
  );
}

// Only explicit date groups establish coverage; an empty array proves no horizon.
function calendarCoverage(payload: Json, fromDate: string, toDate: string): boolean {
  const root = unwrap(payload);
  if (!Array.isArray(root)) return false;
  const dates = new Set(root.filter(group => Array.isArray(group?.raceDays) &&
    typeof group?.date === "string").map(group => group.date.slice(0, 10)));
  for (let day = fromDate; day <= toDate; day = addDays(day, 1)) {
    if (!dates.has(day)) return false;
  }
  return true;
}

function selectTarget(meetings: Json[]): Json | null {
  const candidates = meetings
    .filter((row) => {
      if (
        row.singleTrack !== true ||
        typeof row.raceDate !== "string"
      ) {
        return false;
      }

      if (row.raceDate > localDate) {
        return true;
      }

      if (row.raceDate < localDate) {
        return false;
      }

      if (typeof row.startTimeLocal !== "string") {
        return true;
      }

      return row.startTimeLocal > localDateTime;
    })
    .sort((a, b) =>
      String(a.raceDate).localeCompare(String(b.raceDate)) ||
      String(a.startTime ?? "").localeCompare(
        String(b.startTime ?? ""),
      ),
    );

  return candidates[0] ?? null;
}

function findValues(
  value: Json,
  wanted: string,
  found: Json[],
): void {
  if (Array.isArray(value)) {
    for (const child of value) {
      findValues(child, wanted, found);
    }
    return;
  }

  if (
    value &&
    typeof value === "object"
  ) {
    for (const [key, child] of Object.entries(value)) {
      if (key.toLowerCase() === wanted.toLowerCase()) {
        found.push(child);
      }
      findValues(child, wanted, found);
    }
  }
}

function startsForRace(
  startsResult: Json,
  raceNumber: number,
): Json[] {
  if (
    !startsResult ||
    typeof startsResult !== "object" ||
    Array.isArray(startsResult)
  ) {
    return [];
  }

  const rows = startsResult[String(raceNumber)];

  return Array.isArray(rows)
    ? rows
    : [];
}

function marketForRace(
  marketResult: Json,
  raceNumber: number,
): Json | null {
  if (!Array.isArray(marketResult)) {
    return null;
  }

  return (
    marketResult.find(
      (row: Json) =>
        Number(row?.raceNumber) === raceNumber,
    ) ??
    null
  );
}

function pseudoMinutesBetween(
  laterLocal: string | null,
  earlierLocal: string,
): number | null {
  if (
    typeof laterLocal !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(laterLocal)
  ) {
    return null;
  }

  const later = Date.parse(laterLocal + "Z");
  const earlier = Date.parse(earlierLocal + "Z");

  if (
    !Number.isFinite(later) ||
    !Number.isFinite(earlier)
  ) {
    return null;
  }

  return Math.round(
    ((later - earlier) / 60000) * 10,
  ) / 10;
}

const stateKey = "state/upcoming.json";
const currentPreRaceKey = "state/current-pre-race.json";
const decisionInputKey = "state/decision-input.json";
const decisionSnapshotKey = "state/decision-snapshot.json";

let state = await getJson(stateKey);

const targetNeedsTimezoneUpgrade =
  Boolean(state?.target) &&
  typeof state?.target?.startTime === "string" &&
  !/(?:Z|[+-]\d{2}:\d{2})$/.test(
    state.target.startTime,
  );

// Throttle only confirmed empty discovery results. Known targets retain
// the existing cadence until publication and capture timing are validated.
const lastDiscoveryMs = Date.parse(state?.lastDiscoveryAt ?? "");
const capturedMs = Date.parse(capturedAt);
const confirmedEmpty = state?.calendarValidated === true && state?.calendarCoverageComplete === true && state?.target === null &&
  Array.isArray(state?.meetings) && state.meetings.length === 0 &&
  Number.isFinite(lastDiscoveryMs) && Number.isFinite(capturedMs) &&
  capturedMs >= lastDiscoveryMs;
const emptyDiscoveryDue = !Number.isFinite(lastDiscoveryMs) ||
  !Number.isFinite(capturedMs) || capturedMs < lastDiscoveryMs ||
  state?.calendarValidated !== true ||
  capturedMs - lastDiscoveryMs >= (confirmedEmpty ? 360 : 30) * 60 * 1000;
const discoveryDue =
  state === null ||
  targetNeedsTimezoneUpgrade ||
  (!state?.target ? emptyDiscoveryDue : localMinute % 30 === 0);

let target = state?.target ?? null;

if (discoveryDue) {
  const fromDate = localDate;
  const toDate = addDays(localDate, LOOKAHEAD_DAYS);
  const path =
    `/api/results/racedays/${fromDate}/${toDate}/list`;

  const discovery = await getApi(path);
  const meetings = extractMeetings(discovery.json);
  const nextTarget = selectTarget(meetings);
  const calendarCoverageComplete = calendarCoverage(discovery.json, fromDate, toDate);

  // Missing date coverage is not evidence that a previously known meeting vanished.
  const priorTarget = state?.target;
  if (priorTarget && Date.parse(priorTarget.startTime ?? "") > capturedMs &&
      !meetings.some(m => m.raceDayKey === priorTarget.raceDayKey) &&
      !calendarCoverage(discovery.json, priorTarget.raceDate, priorTarget.raceDate)) {
    throw new Error("Incomplete calendar omits known future target");
  }

  const discoveryBase = `discovery/${localDate}/${stamp}`;

  await putText(
    `${discoveryBase}/response.json`,
    discovery.text,
  );

  await putJson(
    `${discoveryBase}/manifest.json`,
    {
      schemaVersion: "2.0",
      collector: "v75-market-cloud-v2",
      capturedAt,
      localDate,
      localDateTime,
      fromDate,
      toDate,
      endpoint: path,
      responseSha256: await sha256(discovery.text),
      calendarCoverageComplete,
      v75PoolsFound: meetings.length,
      target: nextTarget,
      guardrails: {
        resultsEndpointUsed: false,
        raceDayListEndpointUsed: true,
        outcomesUsed: false,
        modelUsed: false,
        modelRetuned: false,
      },
    },
  );

  const sameTarget =
    state?.target?.raceDayKey &&
    nextTarget?.raceDayKey === state.target.raceDayKey;

  state = {
    schemaVersion: "2.0",
    updatedAt: capturedAt,
    lastDiscoveryAt: capturedAt,
    calendarValidated: true,
    calendarCoverageComplete,
    discoveryEndpoint: path,
    meetings,
    target: nextTarget,
    lastMarketAvailable:
      sameTarget
        ? Boolean(state?.lastMarketAvailable)
        : false,
    lastMarketCheckAt:
      sameTarget
        ? state?.lastMarketCheckAt ?? null
        : null,
    lastMarketHash:
      sameTarget
        ? state?.lastMarketHash ?? null
        : null,
    lastStartsHash:
      sameTarget
        ? state?.lastStartsHash ?? null
        : null,
    currentPreRaceKey:
      sameTarget
        ? state?.currentPreRaceKey ?? null
        : null,
  };

  await putJson(stateKey, state);
  target = nextTarget;
}

if (!target) {
  console.log("STATUS: NO_SINGLE_TRACK_V75_POOL");
  process.exit(0);
}

const targetDate = String(target.raceDate ?? "");
const targetStartTime =
  typeof target.startTime === "string"
    ? target.startTime
    : null;

const targetStartTimeLocal =
  typeof target.startTimeLocal === "string"
    ? target.startTimeLocal
    : null;

const futureRace = targetDate > localDate;
const raceDay = targetDate === localDate;
const targetStarted =
  raceDay &&
  targetStartTimeLocal !== null &&
  targetStartTimeLocal <= localDateTime;

if (targetStarted) {
  console.log(
    `STATUS: TARGET_STARTED ${target.raceDayKey} ${targetStartTime}`,
  );
  process.exit(0);
}

let marketDue = false;

if (raceDay) {
  marketDue = true;
} else if (futureRace) {
  marketDue =
    discoveryDue ||
    (
      Boolean(state?.lastMarketAvailable) &&
      localMinute % 15 === 0
    );
}

if (!marketDue) {
  console.log(
    `STATUS: TARGET_CACHED_NOT_DUE ${target.raceDayKey}`,
  );
  process.exit(0);
}

const marketPath =
  `/api/game/${target.raceDayKey}` +
  "/betdistribution/investment/V75" +
  `?raceNumber=${target.firstRaceNumber}`;

const startsPath =
  `/api/racedays/${target.raceDayKey}/starts`;

const driverChangesPath =
  `/api/game/program/${target.raceDayKey}/driverChanges`;

// Sequential requests ensure a cooldown is persisted before another request starts.
const market = await getApi(marketPath);
const starts = await getApi(startsPath);
const driverChanges = await getApi(driverChangesPath);

// Use completion of the entire response batch, not cron startup, for capture timing.
const receivedAt = new Date();
const startMs = targetStartTime && /(?:Z|[+-]\d{2}:\d{2})$/.test(targetStartTime)
  ? Date.parse(targetStartTime) : NaN;
if (!Number.isFinite(startMs) || receivedAt.getTime() >= startMs || receivedAt.getTime() < now.getTime()) {
  console.warn("STATUS: MARKET_CAPTURE_TIME_UNSAFE", target.raceDayKey);
  process.exit(0);
}
capturedAt = receivedAt.toISOString();
const receivedParts = new Intl.DateTimeFormat("en-CA", {
  timeZone: OSLO, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
}).formatToParts(receivedAt);
const receivedPart = (type: string) => receivedParts.find(row => row.type === type)?.value ?? "";
localDate = `${receivedPart("year")}-${receivedPart("month")}-${receivedPart("day")}`;
localDateTime = `${localDate}T${receivedPart("hour")}:${receivedPart("minute")}:${receivedPart("second")}`;
stamp = capturedAt.replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");

const marketResult = unwrap(market.json);
const startsResult = unwrap(starts.json);
const driverChangesResult = unwrap(driverChanges.json);

const expectedRaceNumbers =
  Array.isArray(target.raceNumbers)
    ? target.raceNumbers.map((value: Json) => Number(value))
    : [];

const actualMarketRaceNumbers =
  Array.isArray(marketResult)
    ? marketResult
        .map((row: Json) => Number(row?.raceNumber))
        .filter((value: number) => Number.isFinite(value))
        .sort((a: number, b: number) => a - b)
    : [];

const marketAvailable =
  Array.isArray(marketResult) &&
  marketResult.length === 7 &&
  JSON.stringify(actualMarketRaceNumbers) ===
    JSON.stringify(expectedRaceNumbers);

const marketUpdatedTimes: Json[] = [];
findValues(marketResult, "updatedTime", marketUpdatedTimes);

const marketHash = await sha256(market.text);
const startsHash = await sha256(starts.text);
const driverChangesHash = await sha256(driverChanges.text);

const legs = expectedRaceNumbers.map(
  (raceNumber: number, index: number) => {
    const marketRace = marketForRace(
      marketResult,
      raceNumber,
    );

    const startRows = startsForRace(
      startsResult,
      raceNumber,
    );

    const marketRows =
      Array.isArray(marketRace?.investmentDistribution)
        ? marketRace.investmentDistribution
        : [];

    const marketByStartNumber = new Map(
      marketRows.map(
        (row: Json) => [
          Number(row?.startNumber),
          row,
        ],
      ),
    );

    const horses = startRows.map(
      (start: Json) => {
        const startNumber = Number(start?.startNumber);
        const marketRow =
          marketByStartNumber.get(startNumber) ?? null;

        return {
          startNumber,
          horseRegistrationNumber:
            start?.horseRegistrationNumber ?? null,
          horseName:
            start?.horseName ?? null,
          driverLicenseNumber:
            start?.driverLicenseNumber ?? null,
          driverName:
            start?.driverName ?? null,
          extraDistance:
            start?.extraDistance ?? null,
          scratched:
            start?.isScratched === true,
          eligible:
            start?.isScratched !== true,
          market: marketRow
            ? {
                percentage:
                  marketRow?.percentage ?? null,
                ranking:
                  marketRow?.ranking ?? null,
                investment:
                  marketRow?.investment ?? null,
                trends:
                  Array.isArray(marketRow?.trends)
                    ? marketRow.trends
                    : [],
              }
            : null,
        };
      },
    );

    return {
      legNumber: index + 1,
      raceNumber,
      raceKey:
        `${target.raceDayKey}#${raceNumber}`,
      startTime:
        target?.raceStartTimes?.[String(raceNumber)] ??
        null,
      marketUpdatedTime:
        marketRace?.updatedTime ?? null,
      horses,
    };
  },
);

const scratchCount = legs.reduce(
  (sum: number, leg: Json) =>
    sum +
    leg.horses.filter(
      (horse: Json) => horse.scratched === true,
    ).length,
  0,
);

const minutesToStart = pseudoMinutesBetween(
  targetStartTimeLocal,
  localDateTime,
);

const preRaceBase =
  `pre-race/${targetDate}/${target.raceDayKey}/${stamp}`;

await putText(
  `${preRaceBase}/market-response.json`,
  market.text,
);

await putText(
  `${preRaceBase}/starts-response.json`,
  starts.text,
);

await putText(
  `${preRaceBase}/driver-changes-response.json`,
  driverChanges.text,
);

const snapshot = {
  schemaVersion: "1.0",
  snapshotType: "v75-pre-race",
  collector: "v75-market-cloud-v2",
  capturedAt,
  localDate,
  localDateTime,
  minutesToStart,
  target,
  sources: {
    discovery: {
      lastDiscoveryAt:
        state?.lastDiscoveryAt ?? null,
      endpoint:
        state?.discoveryEndpoint ?? null,
    },
    market: {
      endpoint: marketPath,
      available: marketAvailable,
      responseSha256: marketHash,
      updatedTimes: [
        ...new Set(
          marketUpdatedTimes.map(
            (value) => String(value),
          ),
        ),
      ].sort(),
      updatedTimeZone: OSLO,
    },
    starts: {
      endpoint: startsPath,
      responseSha256: startsHash,
      scratchCount,
    },
    driverChanges: {
      endpoint: driverChangesPath,
      responseSha256: driverChangesHash,
      count:
        Array.isArray(driverChangesResult)
          ? driverChangesResult.length
          : null,
    },
  },
  legs,
  guardrails: {
    preRaceCollectionPurpose: true,
    resultOutcomeEndpointUsed: false,
    outcomesUsed: false,
    modelUsed: false,
    modelRetuned: false,
    marketPercentagesAreNotWinProbabilities: true,
    scratchedHorsesMarkedIneligible: true,
  },
};

await putJson(
  `${preRaceBase}/snapshot.json`,
  snapshot,
);

await putJson(
  `${preRaceBase}/manifest.json`,
  {
    schemaVersion: "1.0",
    collector: "v75-market-cloud-v2",
    capturedAt,
    localDate,
    localDateTime,
    raceDate: targetDate,
    raceDayKey: target.raceDayKey,
    raceDayName: target.raceDayName ?? null,
    firstRaceNumber: target.firstRaceNumber,
    startTime: targetStartTime,
    minutesToStart,
    marketStatus:
      marketAvailable
        ? "MARKET_AVAILABLE"
        : "V75_FOUND_MARKET_NOT_AVAILABLE",
    marketSha256: marketHash,
    startsSha256: startsHash,
    driverChangesSha256: driverChangesHash,
    scratchCount,
    guardrails: snapshot.guardrails,
  },
);

await putJson(
  currentPreRaceKey,
  snapshot,
);

const decisionInput = {
  schemaVersion: "1.0",
  inputType: "v75-decision-input",
  generatedAt: capturedAt,
  raceDayKey: target.raceDayKey,
  raceDayName: target.raceDayName ?? null,
  startTime: targetStartTime,
  minutesToStart,
  readiness: {
    overall: "PARTIAL",
    market: marketAvailable ? "READY" : "NOT_READY",
    starts: "READY",
    driverChanges: "READY",
    core: "NOT_READY",
    stalltips: "NOT_READY",
    hybrid: "NOT_CALIBRATED",
  },
  sources: {
    preRaceSnapshotKey: currentPreRaceKey,
    marketSha256: marketHash,
    startsSha256: startsHash,
    driverChangesSha256: driverChangesHash,
  },
  legs: legs.map((leg: Json) => ({
    legNumber: leg.legNumber,
    raceNumber: leg.raceNumber,
    raceKey: leg.raceKey,
    startTime: leg.startTime,
    marketUpdatedTime: leg.marketUpdatedTime,
    horses: leg.horses.map((horse: Json) => ({
      startNumber: horse.startNumber,
      horseRegistrationNumber: horse.horseRegistrationNumber,
      horseName: horse.horseName,
      driverLicenseNumber: horse.driverLicenseNumber,
      driverName: horse.driverName,
      scratched: horse.scratched,
      eligible: horse.eligible,
      signals: {
        core: {
          status: "NOT_READY",
          probability: null,
          rank: null,
        },
        market: {
          status:
            horse.market && horse.eligible
              ? "READY"
              : horse.eligible
                ? "NOT_READY"
                : "INELIGIBLE",
          share: horse.market?.percentage ?? null,
          rank: horse.market?.ranking ?? null,
          investment: horse.market?.investment ?? null,
          trends:
            Array.isArray(horse.market?.trends)
              ? horse.market.trends
              : [],
        },
        stalltips: {
          status: "NOT_READY",
          selectionFrequency: null,
          bankerFrequency: null,
        },
        hybrid: {
          status: "NOT_CALIBRATED",
          score: null,
          probability: null,
        },
      },
    })),
  })),
  guardrails: {
    descriptiveOnlyUntilDecisionModelIntegrated: true,
    marketShareIsNotWinProbability: true,
    noOutcomeDataUsed: true,
    scratchedHorsesIneligible: true,
    noAutomaticBetSubmission: true,
  },
};

await putJson(
  `${preRaceBase}/decision-input.json`,
  decisionInput,
);

await putJson(
  decisionInputKey,
  decisionInput,
);

const supportedBudgetsNok = [
  100,
  200,
  300,
  400,
  500,
  600,
  800,
  1000,
];

const decisionSnapshot = {
  schemaVersion: "1.0",
  snapshotType: "v75-decision-snapshot",
  generatedAt: capturedAt,
  raceDayKey: target.raceDayKey,
  raceDayName: target.raceDayName ?? null,
  startTime: targetStartTime,
  minutesToStart,
  status: "PARTIAL",
  readiness: decisionInput.readiness,
  selectedBudgetNok: 400,
  supportedBudgetsNok,
  frontier: supportedBudgetsNok.map((budgetNok: number) => ({
    budgetNok,
    status: "NOT_READY",
    actualCostNok: null,
    rowCount: null,
    estimatedP7: null,
    ticket: null,
    reason: "CORE_AND_OPTIMIZER_NOT_INTEGRATED",
  })),
  recommended: {
    status: "NOT_READY",
    budgetNok: 400,
    actualCostNok: null,
    rowCount: null,
    estimatedP7: null,
    ticket: null,
    bankers: [],
    riskFlags: [],
    reason: "CORE_AND_OPTIMIZER_NOT_INTEGRATED",
  },
  legs: decisionInput.legs.map((leg: Json) => ({
    legNumber: leg.legNumber,
    raceNumber: leg.raceNumber,
    startTime: leg.startTime,
    horses: leg.horses.map((horse: Json) => ({
      startNumber: horse.startNumber,
      horseName: horse.horseName,
      eligible: horse.eligible,
      scratched: horse.scratched,
      signals: horse.signals,
      decision: {
        selected: null,
        banker: null,
        rank: null,
        score: null,
        explanation: null,
      },
    })),
  })),
  warnings: [
    "Core output is not integrated yet.",
    "Stalltips output is not integrated yet.",
    "Hybrid weighting is not calibrated yet.",
    "No ticket recommendation is available until optimizer input is ready.",
  ],
  sourceFreshness: {
    preRaceCapturedAt: capturedAt,
    marketUpdatedTimes:
      snapshot.sources.market.updatedTimes,
    marketAvailable,
    scratchCount,
  },
  guardrails: {
    noOutcomeDataUsed: true,
    marketShareIsNotWinProbability: true,
    noAutomaticBetSubmission: true,
    noFabricatedTicket: true,
    noFabricatedHybridProbability: true,
  },
};

await putJson(
  `${preRaceBase}/decision-snapshot.json`,
  decisionSnapshot,
);

await putJson(
  decisionSnapshotKey,
  decisionSnapshot,
);

const marketBase =
  `market/${targetDate}/${target.raceDayKey}/${stamp}`;

await putText(
  `${marketBase}/investment-response.json`,
  market.text,
);

await putJson(
  `${marketBase}/manifest.json`,
  {
    schemaVersion: "2.0",
    collector: "v75-market-cloud-v2",
    capturedAt,
    localDate,
    localDateTime,
    raceDate: targetDate,
    raceDayKey: target.raceDayKey,
    raceDayName: target.raceDayName ?? null,
    firstRaceNumber: target.firstRaceNumber,
    startTime: targetStartTime,
    minutesToStart,
    endpoint: marketPath,
    status:
      marketAvailable
        ? "MARKET_AVAILABLE"
        : "V75_FOUND_MARKET_NOT_AVAILABLE",
    responseSha256: marketHash,
    updatedTimes: snapshot.sources.market.updatedTimes,
    updatedTimeZone: OSLO,
    scratchCount,
    guardrails: {
      preRaceCollectionPurpose: true,
      resultOutcomeEndpointUsed: false,
      outcomesUsed: false,
      modelUsed: false,
      modelRetuned: false,
    },
  },
);

state = {
  ...(state ?? {}),
  schemaVersion: "2.0",
  updatedAt: capturedAt,
  target,
  lastMarketCheckAt: capturedAt,
  lastMarketAvailable: marketAvailable,
  lastMarketHash: marketHash,
  lastStartsHash: startsHash,
  currentPreRaceKey,
  decisionInputKey,
  decisionSnapshotKey,
};

await putJson(stateKey, state);

console.log(
  `STATUS: ${marketAvailable ? "MARKET_AVAILABLE" : "V75_FOUND_MARKET_NOT_AVAILABLE"}`,
);
console.log(`Race day: ${target.raceDayKey}`);
console.log(`First V75 race: ${target.firstRaceNumber}`);
console.log(`V75 start: ${targetStartTime ?? "UNKNOWN"}`);
console.log(`Minutes to start: ${minutesToStart ?? "UNKNOWN"}`);
console.log(`Scratches: ${scratchCount}`);
console.log(`Market SHA256: ${marketHash}`);
console.log(`Starts SHA256: ${startsHash}`);
console.log(`Decision input: ${decisionInputKey}`);
console.log(`Decision snapshot: ${decisionSnapshotKey}`);
