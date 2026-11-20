import type { Generator, GeneratorConfig } from "@miravo/shared";
import { createExpressionGenerator } from "./expression.ts";
import { createFirstOrderLagGenerator } from "./first-order-lag.ts";
import { createGateGenerator } from "./gate.ts";
import { createHealthDependentGenerator } from "./health-dependent.ts";
import { createHysteresisRelayGenerator } from "./hysteresis-relay.ts";
import { createIntegratorGenerator } from "./integrator.ts";
import { createLeafGenerator } from "./leaf.ts";
import { createSecondOrderGenerator } from "./second-order.ts";
import { createSlewRateLimiterGenerator } from "./slew-rate-limiter.ts";
import { createTransportDelayGenerator } from "./transport-delay.ts";
import { createWeightedSumGenerator } from "./weighted-sum.ts";

/**
 * Create a generator from a validated config. Routes to specialized factories
 * based on the generator type:
 * - health-dependent: delegates to sub-generators per lifecycle stage
 * - dynamic/transformer types: resolve input from other members, params, or nested generators
 * - leaf types: produce values from scratch (sine, noise, ramp, etc.)
 */
function createGenerator(
  config: GeneratorConfig,
  modelName: string,
  memberName: string,
): Generator {
  switch (config.type) {
    case "health-dependent":
      return createHealthDependentGenerator(config, modelName, memberName);

    case "first-order-lag":
      return createFirstOrderLagGenerator(config, modelName, memberName);
    case "integrator":
      return createIntegratorGenerator(config, modelName, memberName);
    case "transport-delay":
      return createTransportDelayGenerator(config, modelName, memberName);
    case "slew-rate-limiter":
      return createSlewRateLimiterGenerator(config, modelName, memberName);
    case "second-order":
      return createSecondOrderGenerator(config, modelName, memberName);
    case "hysteresis-relay":
      return createHysteresisRelayGenerator(config, modelName, memberName);
    case "weighted-sum":
      return createWeightedSumGenerator(config, modelName, memberName);
    case "expression":
      return createExpressionGenerator(config, modelName, memberName);
    case "gate":
      return createGateGenerator(config, modelName, memberName);

    default:
      return createLeafGenerator(config, modelName, memberName);
  }
}

export { createGenerator };
