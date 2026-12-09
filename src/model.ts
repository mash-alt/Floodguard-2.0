export type Role = 'admin' | 'operator' | 'viewer';
export type Action = 'OPEN' | 'CLOSE' | 'AUTO';
export type Position = 'OPEN' | 'CLOSED' | 'UNKNOWN';
export interface Status {
  gatePosition: Position;
  controlMode: 'AUTO' | 'MANUAL';
  waterDetected: boolean;
  waterLevelRaw: number;
  waterLevelPercent?: number;
  confirmingSince: number;
  sensorFault: boolean;
  wifiConnected: boolean;
  online: boolean;
  lastSeen: number;
  lastCommandId?: string;
}
export interface Reading { raw: number; percentage?: number; timestamp: number }
export interface Command { commandId: string; action: Action; timestamp: number; issuedBy: string }
export interface Ack { action: Action; result: 'APPLIED' | 'REJECTED' | 'FAILED'; timestamp: number; detail?: string }
export interface Log { type: string; message: string; timestamp: number }
export interface Config {
  thresholdRaw: number;
  hysteresisRaw: number;
  confirmationMs: number;
  openAngle: number;
  closedAngle: number;
  buzzerEnabled: boolean;
  buzzerMs: number;
}
export const device = 'devices/floodgate_01';
export const heartbeatTimeout = 20_000;
export const commandTimeout = 30_000;
export const numberSettings = [
  ['thresholdRaw', 'Detection threshold (ADC)', 0, 4095],
  ['hysteresisRaw', 'Hysteresis (ADC)', 1, 4095],
  ['confirmationMs', 'Confirmation duration (ms)', 100, 60000],
  ['openAngle', 'Open angle (°)', 0, 180],
  ['closedAngle', 'Closed angle (°)', 0, 180],
  ['buzzerMs', 'Buzzer duration (ms)', 50, 10000],
] as const;
export const timestamp = (value?: number) => value ? new Date(value).toLocaleString() : 'Unavailable';
export const percent = (value?: number) => value == null ? 'Uncalibrated' : value.toFixed(1) + '%';
