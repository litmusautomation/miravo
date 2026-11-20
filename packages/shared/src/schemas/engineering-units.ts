import { z } from "zod";

const MIRAVO_ENGINEERING_UNITS = [
  "%",
  "ACH",
  "A",
  "Hz",
  "L",
  "L/h",
  "L/min",
  "L/s",
  "N",
  "Pa",
  "V",
  "bar",
  "cfm",
  "count",
  "count/m3",
  "degC",
  "h",
  "kN",
  "kVA",
  "kW",
  "kWh",
  "m",
  "m/s",
  "m3",
  "m3/h",
  "min",
  "mm",
  "mm/min",
  "mm/s",
  "ppm",
  "pu",
  "rpm",
  "s",
  "K",
  "degF",
  "g",
  "kg",
  "kg/h",
  "t",
  "t/h",
  "kPa",
  "mbar",
  "psi",
  "m/min",
  "um",
  "uS/cm",
  "mS/cm",
  "mg/L",
  "W",
  "MW",
  "MWh",
  "Nm",
] as const;

const EngineeringUnitSchema = z.enum(MIRAVO_ENGINEERING_UNITS);

type EngineeringUnit = z.infer<typeof EngineeringUnitSchema>;

const ENGINEERING_UNIT_DESCRIPTIONS: ReadonlyMap<EngineeringUnit, string> = new Map([
  ["%", "Percentage"],
  ["ACH", "Air changes per hour"],
  ["A", "Electric current in amperes"],
  ["Hz", "Frequency in hertz"],
  ["L", "Volume in liters"],
  ["L/h", "Volumetric flow in liters per hour"],
  ["L/min", "Volumetric flow in liters per minute"],
  ["L/s", "Volumetric flow in liters per second"],
  ["N", "Force in newtons"],
  ["Pa", "Pressure in pascals"],
  ["V", "Voltage in volts"],
  ["bar", "Pressure in bar"],
  ["cfm", "Volumetric flow in cubic feet per minute"],
  ["count", "Count"],
  ["count/m3", "Particle count per cubic meter"],
  ["degC", "Temperature in degrees Celsius"],
  ["h", "Time in hours"],
  ["kN", "Force in kilonewtons"],
  ["kVA", "Apparent power in kilovolt-amperes"],
  ["kW", "Power in kilowatts"],
  ["kWh", "Energy in kilowatt-hours"],
  ["m", "Length in meters"],
  ["m/s", "Speed in meters per second"],
  ["m3", "Volume in cubic meters"],
  ["m3/h", "Volumetric flow in cubic meters per hour"],
  ["min", "Time in minutes"],
  ["mm", "Length in millimeters"],
  ["mm/min", "Feed rate in millimeters per minute"],
  ["mm/s", "Velocity in millimeters per second"],
  ["ppm", "Parts per million"],
  ["pu", "Per-unit"],
  ["rpm", "Revolutions per minute"],
  ["s", "Time in seconds"],
  ["K", "Temperature in kelvin"],
  ["degF", "Temperature in degrees Fahrenheit"],
  ["g", "Mass in grams"],
  ["kg", "Mass in kilograms"],
  ["kg/h", "Mass flow in kilograms per hour"],
  ["t", "Mass in tonnes"],
  ["t/h", "Mass flow in tonnes per hour"],
  ["kPa", "Pressure in kilopascals"],
  ["mbar", "Pressure in millibar"],
  ["psi", "Pressure in pounds per square inch"],
  ["m/min", "Line speed in meters per minute"],
  ["um", "Length in micrometers"],
  ["uS/cm", "Conductivity in microsiemens per centimeter"],
  ["mS/cm", "Conductivity in millisiemens per centimeter"],
  ["mg/L", "Concentration in milligrams per liter"],
  ["W", "Power in watts"],
  ["MW", "Power in megawatts"],
  ["MWh", "Energy in megawatt-hours"],
  ["Nm", "Torque in newton-meters"],
]);

const ENGINEERING_UNIT_SET = new Set<EngineeringUnit>(MIRAVO_ENGINEERING_UNITS);

function isEngineeringUnit(value: string): value is EngineeringUnit {
  return ENGINEERING_UNIT_SET.has(value as EngineeringUnit);
}

function normalizeEngineeringUnit(unit: string | undefined): EngineeringUnit | undefined {
  if (unit === undefined) {
    return undefined;
  }

  const normalized = unit.trim();
  if (normalized.length === 0) {
    return undefined;
  }

  return isEngineeringUnit(normalized) ? normalized : undefined;
}

export {
  ENGINEERING_UNIT_DESCRIPTIONS,
  EngineeringUnitSchema,
  isEngineeringUnit,
  MIRAVO_ENGINEERING_UNITS,
  normalizeEngineeringUnit,
};
