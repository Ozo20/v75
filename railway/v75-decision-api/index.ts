
import { GetObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";

type Json = any;

const CURRENT_PRE_RACE = "state/current-pre-race.json";
const DECISION_INPUT = "state/decision-input.json";
const DECISION_SNAPSHOT = "state/decision-snapshot.json";
const UPCOMING = "state/upcoming.json";
const CORE_CURRENT = "core/current.json";
const STALLTIPS_CURRENT = "state/stalltips-current.json";

let client: S3Client | null = null;

function storageConfig() {
  const endpoint = Bun.env.V75_S3_ENDPOINT;
  const region = Bun.env.V75_S3_REGION;
  const accessKeyId = Bun.env.V75_S3_ACCESS_KEY_ID;
  const secretAccessKey = Bun.env.V75_S3_SECRET_ACCESS_KEY;
  const bucket = Bun.env.V75_S3_BUCKET;

  const ready = Boolean(
    endpoint &&
    region &&
    accessKeyId &&
    secretAccessKey &&
    bucket
  );

  return {
    ready,
    endpoint,
    region,
    accessKeyId,
    secretAccessKey,
    bucket,
  };
}

function getClient(): S3Client {
  const config = storageConfig();

  if (!config.ready) {
    throw new Error("STORAGE_NOT_CONFIGURED");
  }

  if (!client) {
    client = new S3Client({
      endpoint: config.endpoint!,
      region: config.region!,
      credentials: {
        accessKeyId: config.accessKeyId!,
        secretAccessKey: config.secretAccessKey!,
      },
      forcePathStyle: true,
    });
  }

  return client;
}

async function getJson(key: string): Promise<Json | null> {
  const config = storageConfig();

  if (!config.ready) {
    throw new Error("STORAGE_NOT_CONFIGURED");
  }

  try {
    const response = await getClient().send(
      new GetObjectCommand({
        Bucket: config.bucket!,
        Key: key,
      }),
    );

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

const SETTLEMENT_PREFIX = "settlements/v1/";

async function settlementHistory() {
  const keys: string[] = [];
  let token: string | undefined;
  do {
    const page = await getClient().send(new ListObjectsV2Command({
      Bucket: storageConfig().bucket!,
      Prefix: SETTLEMENT_PREFIX,
      ContinuationToken: token,
    }));
    for (const object of page.Contents ?? []) {
      if (object.Key && /_\d{4}-\d{2}-\d{2}-V75-\d+\.json$/.test(object.Key)) {
        keys.push(object.Key);
      }
    }
    token = page.NextContinuationToken;
  } while (token);

  const recent = keys.sort((left, right) =>
    right.match(/_\d{4}-\d{2}-\d{2}/)![0].localeCompare(left.match(/_\d{4}-\d{2}-\d{2}/)![0])
  ).slice(0, 12);
  const reports = await Promise.all(recent.map(getJson));
  return reports.filter(report => report && Array.isArray(report.results)).map(report => ({
    raceDate: report.raceDate,
    poolKey: report.poolKey,
    status: report.status,
    stalltipsAvailable: report.stalltipsAvailable,
    results: report.results.flatMap((row: Json) => {
      const meeting = row.meetings?.[0];
      if (!meeting) return [];
      return [{
        budgetNok: row.budgetNok,
        variant: row.variant,
        rows: meeting.rows,
        coveredWinningLegs: meeting.coveredWinningLegs,
        costNok: meeting.costNok,
        grossNok: meeting.grossNok ?? null,
        netNok: meeting.netNok ?? null,
      }];
    }),
  }));
}

function reply(
  payload: Json,
  status = 200,
): Response {
  return new Response(
    JSON.stringify(payload, null, 2) + "\n",
    {
      status,
      headers: {
        "content-type":
          "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    },
  );
}

function ageMinutes(
  iso: string | null | undefined,
): number | null {
  if (!iso) return null;

  const parsed = Date.parse(iso);

  if (!Number.isFinite(parsed)) return null;

  return Math.round(
    ((Date.now() - parsed) / 60000) * 10,
  ) / 10;
}

function minutesUntil(
  iso: string | null | undefined,
): number | null {
  if (!iso) return null;

  const parsed = Date.parse(iso);

  if (!Number.isFinite(parsed)) return null;

  return Math.round(
    ((parsed - Date.now()) / 60000) * 10,
  ) / 10;
}

function stalltipsFreshness(
  stalltips: Json,
  raceDayKey: string | null,
  startTime: string | null,
) {
  const capturedAt =
    stalltips?.lastCapturedAt ??
    stalltips?.capturedAt ??
    null;

  const age = ageMinutes(capturedAt);
  const minutesToStart =
    minutesUntil(startTime);

  const maxAgeMinutes =
    minutesToStart !== null &&
    minutesToStart <= 30
      ? 25
      : minutesToStart !== null &&
          minutesToStart <= 120
        ? 45
        : 75;

  const sameTarget =
    Boolean(raceDayKey) &&
    stalltips?.raceDayKey === raceDayKey;

  const enoughSamples =
    Number(stalltips?.sampleCount ?? 0) >= 15;

  return {
    capturedAt,
    ageMinutes: age,
    maxAgeMinutes,
    sameTarget,
    sampleCount:
      stalltips?.sampleCount ?? null,
    uniqueDraftCount:
      stalltips?.uniqueDraftCount ?? null,
    ready:
      sameTarget &&
      enoughSamples &&
      age !== null &&
      age <= maxAgeMinutes,
  };
}

async function loadState() {
  const [
    current,
    input,
    decision,
    upcoming,
    coreCurrent,
    stalltips,
  ] = await Promise.all([
    getJson(CURRENT_PRE_RACE),
    getJson(DECISION_INPUT),
    getJson(DECISION_SNAPSHOT),
    getJson(UPCOMING),
    getJson(CORE_CURRENT),
    getJson(STALLTIPS_CURRENT),
  ]);

  let coreTicket = null;
  let corePredictions = null;

  if (
    coreCurrent &&
    typeof coreCurrent.runPrefix === "string" &&
    coreCurrent.runPrefix
  ) {
    const prefix =
      coreCurrent.runPrefix.replace(/\/$/, "");

    [
      coreTicket,
      corePredictions,
    ] = await Promise.all([
      getJson(
        prefix +
        "/live-ticket.json",
      ),
      getJson(
        prefix +
        "/candidate-v2a-speed-predictions.json",
      ),
    ]);
  }

  return {
    current,
    input,
    decision,
    upcoming,
    coreCurrent,
    coreTicket,
    corePredictions,
    stalltips,
  };
}

function compactStatus(state: Json) {
  const current = state.current;
  const input = state.input;
  const decision = state.decision;
  const upcoming = state.upcoming;
  const coreCurrent = state.coreCurrent;

  const target =
    current?.target ??
    upcoming?.target ??
    null;

  const stalltipsState =
    stalltipsFreshness(
      state.stalltips,
      target?.raceDayKey ??
        input?.raceDayKey ??
        decision?.raceDayKey ??
        null,
      target?.startTime ??
        input?.startTime ??
        decision?.startTime ??
        null,
    );

  const capturedAt =
    current?.capturedAt ??
    input?.generatedAt ??
    null;

  const age = ageMinutes(capturedAt);

  return {
    schemaVersion: "1.0",
    statusType: "v75-system-status",
    generatedAt: new Date().toISOString(),
    raceDayKey:
      target?.raceDayKey ??
      input?.raceDayKey ??
      decision?.raceDayKey ??
      null,
    raceDayName:
      target?.raceDayName ??
      input?.raceDayName ??
      decision?.raceDayName ??
      null,
    startTime:
      target?.startTime ??
      input?.startTime ??
      decision?.startTime ??
      null,
    freshness: {
      capturedAt,
      ageMinutes: age,
      preRaceFresh:
        age !== null &&
        age <= 10,
    },
    readiness: {
      ...(decision?.readiness ??
        input?.readiness ??
        {}),
      core:
        state.coreTicket
          ? "READY"
          : (
              decision?.readiness?.core ??
              input?.readiness?.core ??
              "NOT_READY"
            ),
      stalltips:
        stalltipsState.ready
          ? "READY"
          : "NOT_READY",
    },
    core: coreCurrent
      ? {
          status:
            state.coreTicket
              ? "READY"
              : "SNAPSHOT_ONLY",
          createdAt:
            coreCurrent.createdAt ?? null,
          runPrefix:
            coreCurrent.runPrefix ?? null,
          selectedBudgetNok:
            coreCurrent.selectedBudgetNok ?? null,
          rowPriceNok:
            coreCurrent.rowPriceNok ?? null,
        }
      : {
          status: "NOT_READY",
        },
    decisionStatus:
      state.coreTicket
        ? "CORE_READY"
        : (
            decision?.status ??
            "NOT_READY"
          ),
    selectedBudgetNok:
      decision?.selectedBudgetNok ??
      400,
    recommended:
      decision?.recommended ??
      null,
    scratchCount:
      current?.sources?.starts?.scratchCount ??
      decision?.sourceFreshness?.scratchCount ??
      null,
    stalltips: {
      status:
        stalltipsState.ready
          ? "READY"
          : "NOT_READY",
      freshness:
        stalltipsState,
    },
  };
}

function horseNameFor(
  state: Json,
  legNumber: number,
  startNumber: number,
): string | null {
  const leg =
    Array.isArray(state.current?.legs)
      ? state.current.legs.find(
          (row: Json) =>
            Number(row?.legNumber) === legNumber,
        )
      : null;

  const horse =
    Array.isArray(leg?.horses)
      ? leg.horses.find(
          (row: Json) =>
            Number(row?.startNumber) === startNumber,
        )
      : null;

  return horse?.horseName ?? null;
}

function supportedCoreBudgets(
  state: Json,
): number[] {
  return Array.isArray(
    state.coreTicket?.budgetFrontier,
  )
    ? state.coreTicket.budgetFrontier
        .map(
          (row: Json) =>
            Number(row?.budgetNok),
        )
        .filter(
          (value: number) =>
            Number.isFinite(value),
        )
    : [];
}

function coreTicketForBudget(
  state: Json,
  budgetNok: number,
): Json | null {
  const pkg = state.coreTicket;

  if (
    !pkg ||
    !Array.isArray(pkg.budgetFrontier)
  ) {
    return null;
  }

  const point = pkg.budgetFrontier.find(
    (row: Json) =>
      Number(row?.budgetNok) ===
      budgetNok,
  );

  if (!point) return null;

  const legs = Array.isArray(point.legs)
    ? point.legs.map((leg: Json) => {
        const legNumber = Number(
          leg?.leg,
        );

        const selectedStartNumbers =
          Array.isArray(
            leg?.selectedStartNumbers,
          )
            ? leg.selectedStartNumbers.map(
                (value: Json) =>
                  Number(value),
              )
            : [];

        return {
          legNumber,
          count:
            Number(leg?.k) ||
            selectedStartNumbers.length,
          banker:
            selectedStartNumbers.length === 1,
          probabilityMass:
            leg?.probabilityMass ?? null,
          selections:
            selectedStartNumbers.map(
              (startNumber: number) => ({
                startNumber,
                horseName:
                  horseNameFor(
                    state,
                    legNumber,
                    startNumber,
                  ),
              }),
            ),
        };
      })
    : [];

  const coverage =
    point?.estimatedCoverage ??
    null;

  return {
    schemaVersion: "1.0",
    status: "READY_CORE_ONLY",
    source: "V75_CORE_V1",
    policy:
      pkg.defaultPolicy ??
      "MAX_P7",
    raceDate:
      pkg.raceDate ?? null,
    raceDayKey:
      pkg.raceDayKey ?? null,
    raceDayName:
      pkg.raceDayName ?? null,
    generatedAt:
      state.coreCurrent?.createdAt ??
      null,
    budgetNok,
    actualCostNok:
      point?.actualCostNok ?? null,
    unusedBudgetNok:
      point?.unusedBudgetNok ?? null,
    rows:
      point?.actualRows ?? null,
    rowPriceNok:
      pkg.rowPriceNok ?? null,
    estimatedCoverage: coverage
      ? {
          p5Plus:
            coverage.atLeast5 ?? null,
          p6Plus:
            coverage.atLeast6 ?? null,
          p7:
            coverage.all7 ?? null,
          expectedCoveredWinners:
            coverage.expectedCoveredWinners ??
            null,
          assumption:
            coverage.assumption ?? null,
        }
      : null,
    bankers: legs
      .filter(
        (leg: Json) =>
          leg.banker === true,
      )
      .map(
        (leg: Json) =>
          leg.legNumber,
      ),
    legs,
    sourceStatus: {
      core: "READY",
      market: "COLLECTED_NOT_USED",
      starts: "USED_FOR_ELIGIBILITY",
      stalltips: "NOT_USED",
      hybrid: "NOT_CALIBRATED",
    },
    guardrails: {
      ...(
        state.coreCurrent?.guardrails ??
        {}
      ),
      noAutomaticBetSubmission: true,
    },
    warning:
      pkg.warning ??
      "Coverage estimates are model estimates, not guaranteed odds.",
  };
}

const CORE_SOFTMAX_BETA = 2.872;

function positiveNumber(
  value: Json,
): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0
    ? number
    : 0;
}

function normalizeWeights(
  raw: {
    core: number;
    market: number;
    stall: number;
  },
) {
  const values = {
    core: Math.max(0, Number(raw.core) || 0),
    market: Math.max(0, Number(raw.market) || 0),
    stall: Math.max(0, Number(raw.stall) || 0),
  };

  const total =
    values.core +
    values.market +
    values.stall;

  if (total <= 0) {
    throw new Error(
      "At least one source weight must be > 0.",
    );
  }

  return {
    core: values.core / total,
    market: values.market / total,
    stall: values.stall / total,
    requestedPercent: {
      core: values.core,
      market: values.market,
      stall: values.stall,
      total,
    },
  };
}

function normalizeSignal(
  rows: Array<{
    startNumber: number;
    value: number;
  }>,
) {
  const total = rows.reduce(
    (sum, row) =>
      sum + positiveNumber(row.value),
    0,
  );

  return new Map(
    rows.map((row) => [
      row.startNumber,
      total > 0
        ? positiveNumber(row.value) / total
        : 0,
    ]),
  );
}

function softmaxCoreProbabilities(
  rankings: Json[],
) {
  if (!Array.isArray(rankings) || rankings.length === 0) {
    return new Map<number, number>();
  }

  const scores = rankings.map(
    (row: Json) =>
      Number(row?.score),
  );

  if (
    scores.some(
      (score: number) =>
        !Number.isFinite(score),
    )
  ) {
    return new Map<number, number>();
  }

  const maxScore = Math.max(...scores);

  const expValues = scores.map(
    (score: number) =>
      Math.exp(
        CORE_SOFTMAX_BETA *
        (score - maxScore),
      ),
  );

  const total = expValues.reduce(
    (sum, value) =>
      sum + value,
    0,
  );

  return new Map(
    rankings.map(
      (row: Json, index: number) => [
        Number(row?.startNumber),
        total > 0
          ? expValues[index] / total
          : 0,
      ],
    ),
  );
}

function weightedBlendForBudget(
  state: Json,
  budgetNok: number,
  requestedWeights: {
    core: number;
    market: number;
    stall: number;
  },
): Json | null {
  const baseTicket =
    coreTicketForBudget(
      state,
      budgetNok,
    );

  if (!baseTicket) {
    return null;
  }

  const weights =
    normalizeWeights(
      requestedWeights,
    );

  const stallFresh =
    stalltipsFreshness(
      state.stalltips,
      state.current?.target?.raceDayKey ??
        state.input?.raceDayKey ??
        null,
      state.current?.target?.startTime ??
        state.input?.startTime ??
        null,
    );

  if (
    weights.stall > 0 &&
    !stallFresh.ready
  ) {
    return {
      status: "SOURCE_NOT_READY",
      source: "STALLTIPS",
      freshness: stallFresh,
    };
  }

  if (
    weights.core > 0 &&
    !state.corePredictions
  ) {
    return {
      status: "SOURCE_NOT_READY",
      source: "CORE_PREDICTIONS",
    };
  }

  const legs = baseTicket.legs.map(
    (baseLeg: Json) => {
      const legNumber =
        Number(baseLeg.legNumber);

      const currentLeg =
        Array.isArray(state.current?.legs)
          ? state.current.legs.find(
              (row: Json) =>
                Number(row?.legNumber) ===
                legNumber,
            )
          : null;

      const predictionLeg =
        Array.isArray(
          state.corePredictions?.legs,
        )
          ? state.corePredictions.legs.find(
              (row: Json) =>
                Number(row?.leg) ===
                legNumber,
            )
          : null;

      const stallLeg =
        Array.isArray(state.stalltips?.legs)
          ? state.stalltips.legs.find(
              (row: Json) =>
                Number(row?.legNumber) ===
                legNumber,
            )
          : null;

      const eligibleHorses =
        Array.isArray(currentLeg?.horses)
          ? currentLeg.horses.filter(
              (horse: Json) =>
                horse?.eligible === true &&
                horse?.scratched !== true,
            )
          : [];

      const coreProbabilities =
        softmaxCoreProbabilities(
          predictionLeg?.rankings ?? [],
        );

      const marketNormalized =
        normalizeSignal(
          eligibleHorses.map(
            (horse: Json) => ({
              startNumber:
                Number(
                  horse.startNumber,
                ),
              value:
                positiveNumber(
                  horse.market?.percentage,
                ),
            }),
          ),
        );

      const stallNormalized =
        normalizeSignal(
          eligibleHorses.map(
            (horse: Json) => {
              const stallHorse =
                Array.isArray(
                  stallLeg?.horses,
                )
                  ? stallLeg.horses.find(
                      (row: Json) =>
                        Number(
                          row?.startNumber,
                        ) ===
                        Number(
                          horse.startNumber,
                        ),
                    )
                  : null;

              return {
                startNumber:
                  Number(
                    horse.startNumber,
                  ),
                value:
                  positiveNumber(
                    stallHorse
                      ?.selectionFrequency,
                  ),
              };
            },
          ),
        );

      const scored = eligibleHorses
        .map((horse: Json) => {
          const startNumber =
            Number(
              horse.startNumber,
            );

          const coreValue =
            coreProbabilities.get(
              startNumber,
            ) ?? 0;

          const marketValue =
            marketNormalized.get(
              startNumber,
            ) ?? 0;

          const stallValue =
            stallNormalized.get(
              startNumber,
            ) ?? 0;

          const score =
            weights.core * coreValue +
            weights.market * marketValue +
            weights.stall * stallValue;

          return {
            startNumber,
            horseName:
              horse.horseName ?? null,
            blendedScore:
              score,
            contributions: {
              core:
                weights.core *
                coreValue,
              market:
                weights.market *
                marketValue,
              stall:
                weights.stall *
                stallValue,
            },
            sourceSignals: {
              coreProbability:
                coreValue,
              marketNormalized:
                marketValue,
              marketShare:
                horse.market?.percentage ??
                null,
              stallNormalized:
                stallValue,
              stallSelectionFrequency:
                Array.isArray(
                  stallLeg?.horses,
                )
                  ? (
                      stallLeg.horses.find(
                        (row: Json) =>
                          Number(
                            row?.startNumber,
                          ) ===
                          startNumber,
                      )
                        ?.selectionFrequency ??
                      0
                    )
                  : 0,
            },
          };
        })
        .sort(
          (a: Json, b: Json) =>
            Number(
              b.blendedScore,
            ) -
              Number(
                a.blendedScore,
              ) ||
            a.startNumber -
              b.startNumber,
        );

      const k =
        Number(baseLeg.count) ||
        (
          Array.isArray(
            baseLeg.selections,
          )
            ? baseLeg.selections.length
            : 0
        );

      const selections =
        scored.slice(0, k);

      const coreNumbers =
        Array.isArray(
          baseLeg.selections,
        )
          ? baseLeg.selections.map(
              (horse: Json) =>
                Number(
                  horse.startNumber,
                ),
            )
          : [];

      const blendNumbers =
        selections.map(
          (horse: Json) =>
            Number(
              horse.startNumber,
            ),
        );

      return {
        legNumber,
        k,
        banker:
          k === 1,
        selections,
        coreSelections:
          coreNumbers,
        changed:
          JSON.stringify(
            [...blendNumbers].sort(
              (a, b) => a - b,
            ),
          ) !==
          JSON.stringify(
            [...coreNumbers].sort(
              (a, b) => a - b,
            ),
          ),
      };
    },
  );

  const rows =
    legs.reduce(
      (product: number, leg: Json) =>
        product * Number(leg.k),
      1,
    );

  return {
    schemaVersion: "1.0",
    status: "READY_WEIGHTED_BLEND",
    mode: "WEIGHTED_BLEND_V1",
    raceDayKey:
      baseTicket.raceDayKey,
    raceDayName:
      baseTicket.raceDayName,
    generatedAt:
      new Date().toISOString(),
    budgetNok,
    actualCostNok:
      rows *
      Number(
        baseTicket.rowPriceNok ??
        0.5,
      ),
    rows,
    rowPriceNok:
      baseTicket.rowPriceNok ??
      0.5,
    weights: {
      core:
        weights.core,
      market:
        weights.market,
      stall:
        weights.stall,
      requestedPercent:
        weights.requestedPercent,
    },
    baseAllocation: {
      source:
        "V75_CORE_V1",
      policy:
        baseTicket.policy,
      sameKPerLeg:
        true,
      sameRowsAndCost:
        rows ===
        Number(baseTicket.rows),
    },
    sourceFreshness: {
      stalltips:
        stallFresh,
    },
    legs,
    changes: legs
      .filter(
        (leg: Json) =>
          leg.changed === true,
      )
      .map(
        (leg: Json) => ({
          legNumber:
            leg.legNumber,
          coreSelections:
            leg.coreSelections,
          blendedSelections:
            leg.selections.map(
              (horse: Json) =>
                horse.startNumber,
            ),
        }),
      ),
    guardrails: {
      experimentalBlend: true,
      doesNotRetuneCore: true,
      noOutcomeDataUsed: true,
      sourceSignalsNormalizedWithinLeg: true,
      stalltipsFrequencyIsNotWinProbability: true,
      marketShareIsNotWinProbability: true,
      preservesCoreKAllocation: true,
      noAutomaticBetSubmission: true,
    },
    warning:
      "Weighted Blend v1 preserves the Core number of selections per leg and changes only which horses are selected. It is experimental and not historically calibrated as a full hybrid probability model.",
  };
}

function agreementForBudget(
  state: Json,
  budgetNok: number,
): Json | null {
  const ticket =
    coreTicketForBudget(
      state,
      budgetNok,
    );

  if (!ticket) return null;

  const stalltipsReady =
    stalltipsFreshness(
      state.stalltips,
      state.current?.target?.raceDayKey ??
        state.input?.raceDayKey ??
        null,
      state.current?.target?.startTime ??
        state.input?.startTime ??
        null,
    ).ready;

  const legs = ticket.legs.map(
    (coreLeg: Json) => {
      const legNumber =
        Number(coreLeg.legNumber);

      const currentLeg =
        Array.isArray(state.current?.legs)
          ? state.current.legs.find(
              (row: Json) =>
                Number(row?.legNumber) ===
                legNumber,
            )
          : null;

      const marketHorses =
        Array.isArray(currentLeg?.horses)
          ? currentLeg.horses
              .filter(
                (horse: Json) =>
                  horse?.eligible === true &&
                  horse?.market &&
                  Number(
                    horse.market.ranking,
                  ) > 0,
              )
              .map((horse: Json) => ({
                startNumber:
                  Number(
                    horse.startNumber,
                  ),
                horseName:
                  horse.horseName ?? null,
                share:
                  horse.market.percentage ??
                  null,
                rank:
                  horse.market.ranking ??
                  null,
              }))
              .sort(
                (a: Json, b: Json) =>
                  Number(a.rank) -
                    Number(b.rank) ||
                  Number(b.share ?? 0) -
                    Number(a.share ?? 0),
              )
          : [];

      const stalltipsLeg =
        Array.isArray(state.stalltips?.legs)
          ? state.stalltips.legs.find(
              (row: Json) =>
                Number(row?.legNumber) ===
                legNumber,
            )
          : null;

      const stalltipsHorses =
        Array.isArray(
          stalltipsLeg?.horses,
        )
          ? [...stalltipsLeg.horses]
              .filter(
                (horse: Json) =>
                  horse?.eligible !== false &&
                  horse?.scratched !== true,
              )
              .sort(
                (a: Json, b: Json) =>
                  Number(
                    b.selectionFrequency ??
                    0,
                  ) -
                    Number(
                      a.selectionFrequency ??
                      0,
                    ) ||
                  Number(
                    b.bankerFrequency ??
                    0,
                  ) -
                    Number(
                      a.bankerFrequency ??
                      0,
                    ),
              )
          : [];

      const marketLeader =
        marketHorses[0] ?? null;

      const stalltipsLeader =
        stalltipsHorses[0] ?? null;

      const stalltipsBankerLeader =
        stalltipsHorses
          .filter(
            (horse: Json) =>
              Number(
                horse.bankerFrequency ??
                0,
              ) > 0,
          )
          .sort(
            (a: Json, b: Json) =>
              Number(
                b.bankerFrequency ??
                0,
              ) -
              Number(
                a.bankerFrequency ??
                0,
              ),
          )[0] ?? null;

      const coreNumbers =
        Array.isArray(
          coreLeg.selections,
        )
          ? coreLeg.selections.map(
              (horse: Json) =>
                Number(
                  horse.startNumber,
                ),
            )
          : [];

      const bankerNumber =
        coreLeg.banker === true &&
        coreNumbers.length === 1
          ? coreNumbers[0]
          : null;

      const marketLeaderNumber =
        marketLeader
          ? Number(
              marketLeader.startNumber,
            )
          : null;

      const stalltipsLeaderNumber =
        stalltipsLeader
          ? Number(
              stalltipsLeader.startNumber,
            )
          : null;

      const coreCoversMarket =
        marketLeaderNumber !== null &&
        coreNumbers.includes(
          marketLeaderNumber,
        );

      const coreCoversStalltips =
        stalltipsLeaderNumber !== null &&
        coreNumbers.includes(
          stalltipsLeaderNumber,
        );

      let classification =
        "INSUFFICIENT_EXTERNAL_DATA";

      if (
        marketLeaderNumber !== null &&
        stalltipsLeaderNumber !== null
      ) {
        if (bankerNumber !== null) {
          const marketMatch =
            bankerNumber ===
            marketLeaderNumber;

          const stalltipsMatch =
            bankerNumber ===
            stalltipsLeaderNumber;

          if (
            marketMatch &&
            stalltipsMatch
          ) {
            classification =
              "BANKER_TRIPLE_AGREEMENT";
          } else if (
            marketMatch ||
            stalltipsMatch
          ) {
            classification =
              "BANKER_PARTIAL_AGREEMENT";
          } else {
            classification =
              "BANKER_DISAGREEMENT";
          }
        } else if (
          coreCoversMarket &&
          coreCoversStalltips
        ) {
          classification =
            "COVERS_EXTERNAL_LEADERS";
        } else if (
          coreCoversMarket ||
          coreCoversStalltips
        ) {
          classification =
            "PARTIAL_EXTERNAL_COVERAGE";
        } else {
          classification =
            "EXTERNAL_LEADERS_MISSING";
        }
      }

      return {
        legNumber,
        core: {
          banker:
            bankerNumber !== null,
          selections:
            coreLeg.selections ?? [],
        },
        market: {
          status:
            marketLeader
              ? "READY"
              : "NOT_READY",
          leader:
            marketLeader,
          top3:
            marketHorses.slice(0, 3),
        },
        stalltips: {
          status:
            stalltipsReady &&
            stalltipsLeader
              ? "READY"
              : (
                  stalltipsLeader
                    ? "STALE"
                    : "NOT_READY"
                ),
          leader:
            stalltipsLeader
              ? {
                  startNumber:
                    stalltipsLeader
                      .startNumber,
                  horseName:
                    stalltipsLeader
                      .horseName ??
                    null,
                  selectionFrequency:
                    stalltipsLeader
                      .selectionFrequency ??
                    null,
                  bankerFrequency:
                    stalltipsLeader
                      .bankerFrequency ??
                    null,
                }
              : null,
          bankerLeader:
            stalltipsBankerLeader
              ? {
                  startNumber:
                    stalltipsBankerLeader
                      .startNumber,
                  horseName:
                    stalltipsBankerLeader
                      .horseName ??
                    null,
                  bankerFrequency:
                    stalltipsBankerLeader
                      .bankerFrequency ??
                    null,
                }
              : null,
        },
        external: {
          leadersAgree:
            marketLeaderNumber !==
              null &&
            marketLeaderNumber ===
              stalltipsLeaderNumber,
        },
        classification,
      };
    },
  );

  return {
    schemaVersion: "1.0",
    status:
      stalltipsReady
        ? "READY"
        : "PARTIAL",
    budgetNok,
    raceDayKey:
      ticket.raceDayKey ?? null,
    generatedAt:
      new Date().toISOString(),
    sources: {
      core: "READY",
      market: "READY",
      stalltips:
        stalltipsReady
          ? "READY"
          : "STALE_OR_NOT_READY",
    },
    legs,
    guardrails: {
      descriptiveComparisonOnly: true,
      doesNotChangeTicket: true,
      marketShareIsNotWinProbability: true,
      stalltipsFrequencyIsNotWinProbability: true,
    },
  };
}

const server = Bun.serve({
  port: Number(Bun.env.PORT ?? 3000),

  async fetch(req) {
    const url = new URL(req.url);

    if (req.method !== "GET") {
      return reply(
        { error: "METHOD_NOT_ALLOWED" },
        405,
      );
    }

    if (url.pathname === "/health") {
      const config = storageConfig();

      return reply({
        status: "ok",
        service: "v75-decision-api",
        generatedAt: new Date().toISOString(),
        storageConfigured: config.ready,
      });
    }

    if (!storageConfig().ready) {
      return reply(
        {
          error: "STORAGE_NOT_CONFIGURED",
          service: "v75-decision-api",
        },
        503,
      );
    }

    if (url.pathname === "/api/v1/settlements") {
      try {
        return reply({ meetings: await settlementHistory() });
      } catch {
        return reply({ error: "SETTLEMENT_HISTORY_UNAVAILABLE" }, 503);
      }
    }

    const state = await loadState();

    if (url.pathname === "/api/v1/status") {
      return reply(
        compactStatus(state),
      );
    }

    if (url.pathname === "/api/v1/current") {
      if (!state.current) {
        return reply(
          {
            status:
              "NO_CURRENT_PRE_RACE_SNAPSHOT",
          },
          404,
        );
      }

      return reply(state.current);
    }

    if (url.pathname === "/api/v1/input") {
      if (!state.input) {
        return reply(
          {
            status:
              "NO_DECISION_INPUT",
          },
          404,
        );
      }

      return reply(state.input);
    }

    if (url.pathname === "/api/v1/stalltips") {
      if (!state.stalltips) {
        return reply(
          {
            status:
              "NO_STALLTIPS_SNAPSHOT",
          },
          404,
        );
      }

      const target =
        state.current?.target ??
        state.upcoming?.target ??
        null;

      const freshness =
        stalltipsFreshness(
          state.stalltips,
          target?.raceDayKey ??
            state.input?.raceDayKey ??
            null,
          target?.startTime ??
            state.input?.startTime ??
            null,
        );

      return reply({
        status:
          freshness.ready
            ? "READY"
            : "STALE",
        freshness,
        snapshot:
          state.stalltips,
      });
    }

    if (url.pathname === "/api/v1/blend") {
      const budgetNok = Number(
        url.searchParams.get("budget") ??
        state.coreCurrent?.selectedBudgetNok ??
        400,
      );

      const coreWeight = Number(
        url.searchParams.get("core") ??
        40,
      );
      const marketWeight = Number(
        url.searchParams.get("market") ??
        40,
      );
      const stallWeight = Number(
        url.searchParams.get("stall") ??
        20,
      );

      let blend: Json;

      try {
        blend =
          weightedBlendForBudget(
            state,
            budgetNok,
            {
              core:
                coreWeight,
              market:
                marketWeight,
              stall:
                stallWeight,
            },
          );
      } catch (error: any) {
        return reply(
          {
            status:
              "INVALID_WEIGHTS",
            error:
              String(
                error?.message ??
                error,
              ),
          },
          400,
        );
      }

      if (!blend) {
        return reply(
          {
            status:
              "NO_CORE_TICKET_AVAILABLE",
            budgetNok,
          },
          404,
        );
      }

      const ok =
        blend.status ===
        "READY_WEIGHTED_BLEND";

      return reply(
        blend,
        ok ? 200 : 409,
      );
    }

    if (url.pathname === "/api/v1/agreement") {
      const budgetNok = Number(
        url.searchParams.get("budget") ??
        state.coreTicket?.selectedBudgetNok ??
        state.coreCurrent?.selectedBudgetNok ??
        400,
      );

      const agreement =
        agreementForBudget(
          state,
          budgetNok,
        );

      if (!agreement) {
        return reply(
          {
            status:
              "NO_CORE_TICKET_AVAILABLE",
            budgetNok,
          },
          404,
        );
      }

      return reply(agreement);
    }

    if (url.pathname === "/api/v1/decision") {
      if (!state.decision && !state.coreTicket) {
        return reply(
          {
            status:
              "NO_DECISION_SNAPSHOT",
          },
          404,
        );
      }

      return reply({
        ...(state.decision ?? {}),
        status:
          state.coreTicket
            ? "CORE_READY"
            : (
                state.decision?.status ??
                "NOT_READY"
              ),
        core:
          state.coreCurrent
            ? {
                status:
                  state.coreTicket
                    ? "READY"
                    : "SNAPSHOT_ONLY",
                current:
                  state.coreCurrent,
                ticket:
                  state.coreTicket
                    ? coreTicketForBudget(
                        state,
                        Number(
                          state.coreTicket
                            ?.selectedBudgetNok ??
                          state.coreCurrent
                            ?.selectedBudgetNok ??
                          400,
                        ),
                      )
                    : null,
              }
            : {
                status: "NOT_READY",
              },
        stalltips:
          state.stalltips
            ? {
                status:
                  stalltipsFreshness(
                    state.stalltips,
                    state.current?.target?.raceDayKey ??
                      state.input?.raceDayKey ??
                      null,
                    state.current?.target?.startTime ??
                      state.input?.startTime ??
                      null,
                  ).ready
                    ? "READY"
                    : "STALE",
                snapshot:
                  state.stalltips,
              }
            : {
                status: "NOT_READY",
              },
      });
    }

    if (url.pathname === "/api/v1/frontier") {
      if (state.coreTicket) {
        const budgets =
          supportedCoreBudgets(state);

        return reply({
          schemaVersion: "1.0",
          status: "READY_CORE_ONLY",
          raceDayKey:
            state.coreTicket.raceDayKey ??
            null,
          raceDayName:
            state.coreTicket.raceDayName ??
            null,
          generatedAt:
            state.coreCurrent?.createdAt ??
            null,
          policy:
            state.coreTicket.defaultPolicy ??
            "MAX_P7",
          frontier:
            budgets.map(
              (budgetNok: number) => {
                const ticket =
                  coreTicketForBudget(
                    state,
                    budgetNok,
                  );

                return {
                  budgetNok,
                  actualCostNok:
                    ticket?.actualCostNok ??
                    null,
                  rows:
                    ticket?.rows ?? null,
                  p5Plus:
                    ticket
                      ?.estimatedCoverage
                      ?.p5Plus ??
                    null,
                  p6Plus:
                    ticket
                      ?.estimatedCoverage
                      ?.p6Plus ??
                    null,
                  p7:
                    ticket
                      ?.estimatedCoverage
                      ?.p7 ??
                    null,
                };
              },
            ),
        });
      }

      if (!state.decision) {
        return reply(
          {
            status:
              "NO_DECISION_SNAPSHOT",
          },
          404,
        );
      }

      return reply({
        raceDayKey:
          state.decision.raceDayKey,
        generatedAt:
          state.decision.generatedAt,
        status:
          state.decision.status,
        frontier:
          state.decision.frontier ?? [],
      });
    }

    if (url.pathname === "/api/v1/ticket") {
      const budgetNok = Number(
        url.searchParams.get("budget") ??
        state.coreCurrent?.selectedBudgetNok ??
        state.decision?.selectedBudgetNok ??
        400,
      );

      if (state.coreTicket) {
        const ticket =
          coreTicketForBudget(
            state,
            budgetNok,
          );

        if (!ticket) {
          return reply(
            {
              status:
                "UNSUPPORTED_BUDGET",
              budgetNok,
              supportedBudgetsNok:
                supportedCoreBudgets(
                  state,
                ),
            },
            400,
          );
        }

        return reply(ticket);
      }

      if (!state.decision) {
        return reply(
          {
            status:
              "NO_TICKET_AVAILABLE",
          },
          404,
        );
      }

      const row =
        Array.isArray(
          state.decision.frontier,
        )
          ? state.decision.frontier.find(
              (candidate: Json) =>
                Number(
                  candidate?.budgetNok,
                ) === budgetNok,
            )
          : null;

      if (!row) {
        return reply(
          {
            status:
              "UNSUPPORTED_BUDGET",
            budgetNok,
            supportedBudgetsNok:
              state.decision
                .supportedBudgetsNok ??
              [],
          },
          400,
        );
      }

      return reply(row);
    }

    return reply({
      service: "v75-decision-api",
      endpoints: [
        "/health",
        "/api/v1/status",
        "/api/v1/settlements",
        "/api/v1/current",
        "/api/v1/input",
        "/api/v1/stalltips",
        "/api/v1/blend?budget=400&core=40&market=40&stall=20",
        "/api/v1/agreement?budget=400",
        "/api/v1/decision",
        "/api/v1/frontier",
        "/api/v1/ticket?budget=400",
      ],
    });
  },
});

console.log(
  `v75-decision-api listening on port ${server.port}`,
);

try {
  const startupState = await loadState();
  const startupTicket =
    coreTicketForBudget(
      startupState,
      400,
    );

  console.log(
    "CORE_TICKET_ADAPTER " +
    JSON.stringify({
      status:
        startupTicket?.status ??
        "NOT_READY",
      budgetNok:
        startupTicket?.budgetNok ??
        null,
      actualCostNok:
        startupTicket?.actualCostNok ??
        null,
      rows:
        startupTicket?.rows ??
        null,
      legs:
        Array.isArray(
          startupTicket?.legs,
        )
          ? startupTicket.legs.length
          : 0,
      bankers:
        startupTicket?.bankers ??
        [],
    }),
  );

  const startupAgreement =
    agreementForBudget(
      startupState,
      400,
    );

  console.log(
    "SIGNAL_AGREEMENT " +
    JSON.stringify({
      status:
        startupAgreement?.status ??
        "NOT_READY",
      legs:
        Array.isArray(
          startupAgreement?.legs,
        )
          ? startupAgreement.legs.map(
              (leg: Json) => ({
                leg:
                  leg.legNumber,
                classification:
                  leg.classification,
                core:
                  leg.core?.selections?.map(
                    (horse: Json) =>
                      horse.startNumber,
                  ) ?? [],
                market:
                  leg.market?.leader
                    ?.startNumber ??
                  null,
                stalltips:
                  leg.stalltips?.leader
                    ?.startNumber ??
                  null,
              }),
            )
          : [],
    }),
  );

  const startupBlend =
    weightedBlendForBudget(
      startupState,
      400,
      {
        core: 40,
        market: 40,
        stall: 20,
      },
    );

  console.log(
    "WEIGHTED_BLEND_40_40_20 " +
    JSON.stringify({
      status:
        startupBlend?.status ??
        "NOT_READY",
      rows:
        startupBlend?.rows ??
        null,
      cost:
        startupBlend?.actualCostNok ??
        null,
      changes:
        startupBlend?.changes ??
        [],
      legs:
        Array.isArray(
          startupBlend?.legs,
        )
          ? startupBlend.legs.map(
              (leg: Json) => ({
                leg:
                  leg.legNumber,
                selections:
                  leg.selections?.map(
                    (horse: Json) =>
                      horse.startNumber,
                  ) ?? [],
              }),
            )
          : [],
    }),
  );
} catch (error: any) {
  console.error(
    "CORE_TICKET_ADAPTER_FAILED",
    String(error?.message ?? error),
  );
}
