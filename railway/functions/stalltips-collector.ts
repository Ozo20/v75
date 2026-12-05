
import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

type Json = any;

const SAMPLE_COUNT = 20;
const REQUEST_DELAY_MS = 1000;
const CURRENT_PRE_RACE = "state/current-pre-race.json";
const STALLTIPS_CURRENT = "state/stalltips-current.json";

const requiredEnv = (name: string): string => {
  const value = Bun.env[name];
  if (!value) {
    throw new Error(
      `Missing required environment variable: ${name}`,
    );
  }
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

    return JSON.parse(
      await response.Body.transformToString(),
    );
  } catch (error: any) {
    const status =
      error?.$metadata?.httpStatusCode ??
      error?.statusCode ??
      null;
    const name = String(error?.name ?? "");

    if (status === 404 || name === "NoSuchKey") {
      return null;
    }

    throw error;
  }
}

async function putJson(
  key: string,
  payload: Json,
): Promise<void> {
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: JSON.stringify(payload, null, 2) + "\n",
      ContentType: "application/json",
    }),
  );
}

async function putBytes(
  key: string,
  body: Uint8Array,
  contentType: string,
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

function sha256Hex(
  body: Uint8Array,
): string {
  return new Bun.CryptoHasher("sha256")
    .update(body)
    .digest("hex");
}

function sleep(ms: number) {
  return new Promise(
    (resolve) => setTimeout(resolve, ms),
  );
}

function minutesUntil(
  iso: string | null | undefined,
): number | null {
  if (!iso) return null;

  const value = Date.parse(iso);

  if (!Number.isFinite(value)) return null;

  return Math.round(
    ((value - Date.now()) / 60000) * 10,
  ) / 10;
}

function ageMinutes(
  iso: string | null | undefined,
): number | null {
  if (!iso) return null;

  const value = Date.parse(iso);

  if (!Number.isFinite(value)) return null;

  return Math.round(
    ((Date.now() - value) / 60000) * 10,
  ) / 10;
}

function sampleIntervalMinutes(
  minutesToStart: number | null,
): number {
  if (
    minutesToStart !== null &&
    minutesToStart <= 30
  ) {
    return 15;
  }

  if (
    minutesToStart !== null &&
    minutesToStart <= 120
  ) {
    return 30;
  }

  return 60;
}

function stampFrom(iso: string) {
  return iso
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
}

function findHorse(
  preRace: Json,
  legNumber: number,
  startNumber: number,
) {
  const leg =
    Array.isArray(preRace?.legs)
      ? preRace.legs.find(
          (row: Json) =>
            Number(row?.legNumber) === legNumber,
        )
      : null;

  return Array.isArray(leg?.horses)
    ? leg.horses.find(
        (row: Json) =>
          Number(row?.startNumber) ===
          startNumber,
      )
    : null;
}

const preRace = await getJson(CURRENT_PRE_RACE);

if (!preRace?.target) {
  console.log("STATUS: NO_PRE_RACE_TARGET");
  process.exit(0);
}

const target = preRace.target;
const raceDayKey = String(target.raceDayKey ?? "");
const raceDate = String(
  target.raceDate ??
  raceDayKey.match(/\d{4}-\d{2}-\d{2}$/)?.[0] ??
  "",
);
const trackCode = String(target.trackCode ?? "");
const bettingTrackCode = String(target.bettingTrackCode ?? "");
const candidateTrackCodes = [...new Set(
  [bettingTrackCode, trackCode].filter(Boolean),
)];
console.log("STATUS: STALLTIPS_TARGET", JSON.stringify({
  raceDayKey,
  raceDate,
  trackCode,
  bettingTrackCode: bettingTrackCode || null,
  firstRaceNumber: target.firstRaceNumber ?? null,
  poolKey: target.poolKey ?? null,
  candidateTrackCodes,
}));
const startTime =
  typeof target.startTime === "string"
    ? target.startTime
    : null;

if (
  !raceDayKey ||
  !raceDate ||
  candidateTrackCodes.length === 0 ||
  !startTime
) {
  throw new Error(
    "Incomplete pre-race target for Stalltips collection.",
  );
}

const minutesToStart = minutesUntil(startTime);

if (
  minutesToStart !== null &&
  minutesToStart <= 0
) {
  console.log(
    `STATUS: TARGET_STARTED ${raceDayKey}`,
  );
  process.exit(0);
}

const previous = await getJson(STALLTIPS_CURRENT);
const previousAge = ageMinutes(
  previous?.lastCapturedAt ??
  previous?.capturedAt ??
  null,
);
const minimumInterval =
  sampleIntervalMinutes(minutesToStart);

const sameTarget =
  previous?.raceDayKey === raceDayKey;

if (
  sameTarget &&
  previousAge !== null &&
  previousAge < minimumInterval
) {
  console.log(
    `STATUS: STALLTIPS_CACHED_NOT_DUE age=${previousAge}m interval=${minimumInterval}m`,
  );
  process.exit(0);
}

const candidates = [
  ...candidateTrackCodes.map(track => ({ track, stakeOre: 38900, level: 3, profile: "legacy" })),
  ...[...new Set([trackCode, bettingTrackCode].filter(Boolean))]
    .map(track => ({ track, stakeOre: 14700, level: 2, profile: "standard" })),
];
type DraftCandidate = typeof candidates[number];

function endpointFor(candidate: DraftCandidate): string {
  const betData = [
    `d:${raceDate}`,
    `t:${candidate.track}`,
    "g:V75",
    "org:NR",
    `p:${candidate.stakeOre}`,
    "o:2",
    `l:${candidate.level}`,
  ].join("|");
  return "https://www.rikstoto.no/api/lyntoto/draft?betData=" + encodeURIComponent(betData);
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
  const key = "state/http-cooldown/stalltips.json";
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

async function fetchDraft(candidate: DraftCandidate) {
  const response = await persistentHttp(() => fetch(endpointFor(candidate), {
    headers: {
      Accept: "application/json",
      "Accept-Language": "nb-NO,nb;q=0.9",
      Referer: "https://www.rikstoto.no/",
      "User-Agent": "Mozilla/5.0 (compatible; V75StalltipsCollector/1.0)",
    },
    signal: AbortSignal.timeout(10000),
  }));
  if (!response.ok) throw new Error(`Stalltips draft HTTP ${response.status}`);
  const rawBody = new Uint8Array(await response.arrayBuffer());
  const payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBody));
  return { response, rawBody, payload };
}

let activeCandidate = candidates[0];
const samples: Json[] = [];
const rawResponses: Json[] = [];
const exactRawResponses: Array<{
  sampleNumber: number;
  capturedAt: string;
  httpStatus: number;
  contentType: string;
  responseSha256: string;
  byteLength: number;
  body: Uint8Array;
}> = [];
const firstCapturedAt = new Date().toISOString();

for (
  let sampleIndex = 0;
  sampleIndex < SAMPLE_COUNT;
  sampleIndex += 1
) {
  let draft = await fetchDraft(activeCandidate);
  // Choose one profile before accepting any sample and keep it for the batch.
  if (sampleIndex === 0) {
    for (const candidate of candidates.slice(1)) {
      if (draft.payload?.success !== false ||
          draft.payload?.errorCode !== "LyntotoSelectionsCannotBeCreated") break;
      console.warn("STATUS: STALLTIPS_DRAFT_FALLBACK", JSON.stringify({
        rejectedTrack: activeCandidate.track,
        rejectedProfile: activeCandidate.profile,
        nextTrack: candidate.track,
        nextProfile: candidate.profile,
      }));
      activeCandidate = candidate;
      draft = await fetchDraft(activeCandidate);
    }
  }

  const { response, rawBody, payload } = draft;
  const sampleCapturedAt = new Date().toISOString();
  if (Date.parse(sampleCapturedAt) >= Date.parse(startTime)) {
    console.warn("STATUS: STALLTIPS_CAPTURE_CROSSED_START", raceDayKey);
    process.exit(0);
  }

  const result =
    payload?.success === true
      ? payload.result
      : null;

  const selections = result?.selections;
  const validSelections = Array.isArray(selections) &&
    selections.length === 7 &&
    new Set(selections.map(selection => Number(selection?.legNumber))).size === 7 &&
    selections.every(selection => {
      const leg = Number(selection?.legNumber);
      return Number.isInteger(leg) && leg >= 1 && leg <= 7 &&
        Array.isArray(selection.marks) && selection.marks.length > 0 &&
        selection.marks.every(mark => Number.isInteger(Number(mark)) && Number(mark) > 0);
    });

  if (
    !result ||
    result.product !== "V75" ||
    result.raceDayKey !== raceDayKey ||
    !validSelections
  ) {
    // A successful HTTP response is not necessarily a usable V75 draft.
    // Keep the last good snapshot unchanged and report only schema metadata,
    // never the full response body or credentials.
    const reasons = [
      !result ? "missing_result_or_success_false" : null,
      result && result.product !== "V75" ? "product_mismatch" : null,
      result && result.raceDayKey !== raceDayKey ? "race_day_mismatch" : null,
      result && !Array.isArray(result.selections) ? "missing_selections" : null,
      result && Array.isArray(result.selections) &&
      result.selections.length !== 7 ? "unexpected_leg_count" : null,
      result && Array.isArray(selections) && !validSelections ? "invalid_leg_marks" : null,
    ].filter(Boolean);
    console.warn("STATUS: STALLTIPS_RESPONSE_REJECTED");
    console.warn(JSON.stringify({
      reason: reasons,
      httpStatus: response.status,
      contentType: response.headers.get("content-type"),
      payloadSuccess: payload?.success ?? null,
      upstreamErrorCode: payload?.errorCode == null ? null : String(payload.errorCode).slice(0, 100),
      upstreamMessage: payload?.message == null ? null : String(payload.message).slice(0, 300),
      payloadKeys: payload && typeof payload === "object"
        ? Object.keys(payload).slice(0, 20) : [],
      resultKeys: result && typeof result === "object"
        ? Object.keys(result).slice(0, 20) : [],
      product: result?.product ?? null,
      receivedRaceDayKey: result?.raceDayKey ?? null,
      expectedRaceDayKey: raceDayKey,
      selectedTrackCode: activeCandidate.track,
      selectedProfile: activeCandidate.profile,
      publishedTrackCode: trackCode,
      publishedBettingTrackCode: bettingTrackCode || null,
      receivedLegCount: Array.isArray(result?.selections)
        ? result.selections.length : null,
      successfulSamplesBeforeRejection: samples.length,
    }));
    process.exit(0);
  }

  const sampleNumber =
    sampleIndex + 1;

  const responseSha256 =
    sha256Hex(rawBody);

  samples.push(result);

  rawResponses.push({
    sampleNumber,
    capturedAt: sampleCapturedAt,
    response: payload,
  });

  exactRawResponses.push({
    sampleNumber,
    capturedAt: sampleCapturedAt,
    httpStatus: response.status,
    contentType:
      response.headers.get("content-type") ??
      "application/json",
    responseSha256,
    byteLength: rawBody.byteLength,
    body: rawBody,
  });

  if (sampleIndex + 1 < SAMPLE_COUNT) {
    await sleep(REQUEST_DELAY_MS);
  }
}

const lastCapturedAt = exactRawResponses.at(-1)!.capturedAt;
const endpoint = endpointFor(activeCandidate);

const counts = new Map<
  string,
  {
    legNumber: number;
    startNumber: number;
    selectionCount: number;
    bankerCount: number;
  }
>();

for (const sample of samples) {
  for (const selection of sample.selections) {
    const legNumber = Number(selection.legNumber);
    const marks =
      Array.isArray(selection.marks)
        ? selection.marks.map(
            (value: Json) => Number(value),
          )
        : [];

    const isBanker = marks.length === 1;

    for (const startNumber of marks) {
      const key =
        `${legNumber}:${startNumber}`;

      const current =
        counts.get(key) ?? {
          legNumber,
          startNumber,
          selectionCount: 0,
          bankerCount: 0,
        };

      current.selectionCount += 1;

      if (isBanker) {
        current.bankerCount += 1;
      }

      counts.set(key, current);
    }
  }
}

const legs = Array.from({ length: 7 }, (_, i) => {
  const legNumber = i + 1;

  const horses = Array.from(
    counts.values(),
  )
    .filter(
      (row) =>
        row.legNumber === legNumber,
    )
    .map((row) => {
      const horse = findHorse(
        preRace,
        legNumber,
        row.startNumber,
      );

      return {
        startNumber: row.startNumber,
        horseName:
          horse?.horseName ?? null,
        eligible:
          horse?.eligible ?? null,
        scratched:
          horse?.scratched ?? null,
        selectionCount:
          row.selectionCount,
        selectionFrequency:
          row.selectionCount /
          SAMPLE_COUNT,
        bankerCount:
          row.bankerCount,
        bankerFrequency:
          row.bankerCount /
          SAMPLE_COUNT,
      };
    })
    .sort(
      (a, b) =>
        b.selectionFrequency -
          a.selectionFrequency ||
        b.bankerFrequency -
          a.bankerFrequency ||
        a.startNumber -
          b.startNumber,
    );

  return {
    legNumber,
    horses,
    alwaysSelected: horses
      .filter(
        (horse) =>
          horse.selectionCount ===
          SAMPLE_COUNT,
      )
      .map(
        (horse) =>
          horse.startNumber,
      ),
    bankerCandidates: horses
      .filter(
        (horse) =>
          horse.bankerCount > 0,
      )
      .map((horse) => ({
        startNumber:
          horse.startNumber,
        bankerFrequency:
          horse.bankerFrequency,
      })),
  };
});

const uniqueDrafts =
  new Set(
    samples.map(
      (sample) =>
        JSON.stringify(
          sample.selections.map(
            (row: Json) => ({
              legNumber:
                row.legNumber,
              marks:
                row.marks,
            }),
          ),
        ),
    ),
  ).size;

const capturedAt = lastCapturedAt;
const snapshot = {
  schemaVersion: "1.0",
  snapshotType:
    "v75-stalltips-consensus",
  source:
    "RIKSTOTO_LYNTOTO_DRAFT",
  capturedAt,
  firstCapturedAt,
  lastCapturedAt,
  raceDate,
  raceDayKey,
  raceDayName:
    target.raceDayName ?? null,
  trackCode,
  bettingTrackCode: bettingTrackCode || null,
  effectiveLyntotoTrackCode: activeCandidate.track,
  product: "V75",
  startTime,
  minutesToStart:
    minutesUntil(startTime),
  requestedStakeOre: activeCandidate.stakeOre,
  draftProfile: activeCandidate.profile,
  draftLevel: activeCandidate.level,
  rowPriceOre:
    samples[0]?.rowPrice ?? null,
  sampleCount: SAMPLE_COUNT,
  uniqueDraftCount: uniqueDrafts,
  sampling: {
    requestDelayMs:
      REQUEST_DELAY_MS,
    dynamicMinimumIntervalMinutes:
      minimumInterval,
  },
  legs,
  guardrails: {
    descriptiveOnly: true,
    generatorFrequencyIsNotWinProbability:
      true,
    outcomesUsed: false,
    marketUsed: false,
    coreModelUsed: false,
    noAutomaticBetSubmission: true,
  },
};

const stamp = stampFrom(capturedAt);
const base =
  `stalltips/${raceDate}/${raceDayKey}/${stamp}`;

const rawManifestSamples: Json[] = [];

for (const rawSample of exactRawResponses) {
  const sampleName =
    `sample-${String(
      rawSample.sampleNumber,
    ).padStart(2, "0")}.json`;

  const objectKey =
    `${base}/raw/${sampleName}`;

  await putBytes(
    objectKey,
    rawSample.body,
    rawSample.contentType,
  );

  rawManifestSamples.push({
    sampleNumber:
      rawSample.sampleNumber,
    capturedAt:
      rawSample.capturedAt,
    httpStatus:
      rawSample.httpStatus,
    contentType:
      rawSample.contentType,
    responseSha256:
      rawSample.responseSha256,
    byteLength:
      rawSample.byteLength,
    objectKey,
  });
}

await putJson(
  `${base}/raw-manifest.json`,
  {
    schemaVersion: "1.0",
    collector:
      "v75-stalltips-cloud-v2",
    captureType:
      "v75-stalltips-byte-exact",
    raceDate,
    raceDayKey,
    raceDayName:
      target.raceDayName ?? null,
    trackCode,
    product: "V75",
    startTime,
    endpoint,
    draftProfile: activeCandidate.profile,
    requestedStakeOre: activeCandidate.stakeOre,
    draftLevel: activeCandidate.level,
    firstCapturedAt:
      rawManifestSamples[0]?.capturedAt ??
      firstCapturedAt,
    lastCapturedAt:
      rawManifestSamples[
        rawManifestSamples.length - 1
      ]?.capturedAt ??
      lastCapturedAt,
    sampleCount:
      rawManifestSamples.length,
    samples:
      rawManifestSamples,
    guardrails: {
      rawResponseBytesPreserved:
        true,
      responseBodyReserialized:
        false,
      descriptiveOnly:
        true,
      outcomesUsed:
        false,
      marketUsed:
        false,
      coreModelUsed:
        false,
      noAutomaticBetSubmission:
        true,
    },
  },
);

await putJson(
  `${base}/raw-samples.json`,
  {
    schemaVersion: "1.0",
    endpoint,
    firstCapturedAt,
    lastCapturedAt,
    samples: rawResponses,
  },
);

await putJson(
  `${base}/consensus.json`,
  snapshot,
);

await putJson(
  STALLTIPS_CURRENT,
  snapshot,
);

console.log("STATUS: STALLTIPS_AVAILABLE");
console.log(`Race day: ${raceDayKey}`);
console.log(`Samples: ${SAMPLE_COUNT}`);
console.log(`Draft profile: ${activeCandidate.profile} (${activeCandidate.stakeOre} øre)`);
console.log(`Unique drafts: ${uniqueDrafts}`);
console.log(
  `Minutes to start: ${snapshot.minutesToStart ?? "UNKNOWN"}`,
);
console.log(
  `Current: ${STALLTIPS_CURRENT}`,
);
