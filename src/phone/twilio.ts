import twilio from "twilio";
import { config } from "../config.ts";

let client: ReturnType<typeof twilio> | undefined;
const api = () => (client ??= twilio(config.twilio.accountSid, config.twilio.authToken));

export const relayPath = (kind: "call" | "verify", id: string) => `/relay/${kind}/${id}`;

function relayTwiml(kind: "call" | "verify", id: string, voice: string, options: { talksOver?: boolean } = {}): string {
  const response = new twilio.twiml.VoiceResponse();
  response.connect().conversationRelay({
    url: `${config.publicOrigin.replace(/^http/, "ws")}${relayPath(kind, id)}`,
    language: "en-US",
    ttsProvider: "ElevenLabs",
    voice,
    transcriptionProvider: "Deepgram",
    speechModel: "nova-3-general",
    turnDetection: true,
    events: "speaker-events",
    // A caller who talks over the bot must not be silenced by the bot's own voice.
    interruptible: options.talksOver ? "none" : "speech",
    reportInputDuringAgentSpeech: "speech",
    partialPrompts: Boolean(options.talksOver),
    // Twilio's own types still list some of these as booleans only.
  } as object);
  return response.toString();
}

export async function placeTestCall(call: { id: string; to: string; voice: string; talksOver: boolean }): Promise<string> {
  const created = await api().calls.create({
    to: call.to,
    from: config.twilio.from,
    twiml: relayTwiml("call", call.id, call.voice, call),
    timeout: 30,
    timeLimit: 240,
    record: true,
    recordingStatusCallback: `${config.publicOrigin}/twilio/recording/${call.id}`,
    recordingStatusCallbackEvent: ["completed"],
    statusCallback: `${config.publicOrigin}/twilio/status/call/${call.id}`,
    statusCallbackEvent: ["completed"],
  });
  return created.sid;
}

/** The ownership check. Not recorded. */
export async function placeVerifyCall(verification: { id: string; to: string; voice: string }): Promise<string> {
  const created = await api().calls.create({
    to: verification.to,
    from: config.twilio.from,
    twiml: relayTwiml("verify", verification.id, verification.voice),
    timeout: 30,
    timeLimit: 75,
    statusCallback: `${config.publicOrigin}/twilio/status/verify/${verification.id}`,
    statusCallbackEvent: ["completed"],
  });
  return created.sid;
}

export async function hangUp(callSid: string): Promise<void> {
  await api().calls(callSid).update({ status: "completed" });
}

export async function deleteRecording(recordingSid: string): Promise<void> {
  try {
    await api().recordings(recordingSid).remove();
  } catch (error) {
    if ((error as { status?: number }).status !== 404) throw error;
  }
}

/** Streams a recording from Twilio, so that nobody else ever sees our Twilio login. */
export function fetchRecording(recordingSid: string, range?: string): Promise<Response> {
  const login = Buffer.from(`${config.twilio.accountSid}:${config.twilio.authToken}`).toString("base64");
  return fetch(`https://api.twilio.com/2010-04-01/Accounts/${config.twilio.accountSid}/Recordings/${recordingSid}.mp3`, {
    headers: { Authorization: `Basic ${login}`, ...(range ? { Range: range } : {}) },
  });
}

export function signedByTwilio(signature: string | undefined, pathAndQuery: string, params: Record<string, string>): boolean {
  return Boolean(
    signature && twilio.validateRequest(config.twilio.authToken, signature, config.publicOrigin + pathAndQuery, params),
  );
}

/** Twilio signs the WebSocket handshake with the wss:// address from our TwiML. */
export function socketSignedByTwilio(signature: string | undefined, path: string): boolean {
  if (!signature) return false;
  const https = config.publicOrigin + path;
  const wss = https.replace(/^http/, "ws");
  return [wss, `${wss}/`, https].some((url) => twilio.validateRequest(config.twilio.authToken, signature, url, {}));
}
