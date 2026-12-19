let audioContext: AudioContext | undefined;

function getAudioContext(): AudioContext {
  audioContext ??= new AudioContext();
  return audioContext;
}

function playTone(context: AudioContext, mentioned: boolean): void {
  const start = context.currentTime;
  const tones = mentioned ? [880, 659.25, 1046.5] : [659.25, 880];
  tones.forEach((frequency, index) => {
    const offset = index * 0.12;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(frequency, start + offset);
    gain.gain.setValueAtTime(0.0001, start + offset);
    gain.gain.exponentialRampToValueAtTime(0.08, start + offset + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + 0.18);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start(start + offset);
    oscillator.stop(start + offset + 0.18);
    oscillator.onended = () => {
      oscillator.disconnect();
      gain.disconnect();
    };
  });
}

export function unlockNotificationSound(): void {
  const context = getAudioContext();
  if (context.state === 'suspended') void context.resume().catch(() => undefined);
}

export function playMessageNotification(mentioned = false): void {
  const context = getAudioContext();
  if (context.state === 'running') {
    playTone(context, mentioned);
    return;
  }
  if (context.state === 'suspended') {
    void context.resume().then(() => playTone(context, mentioned)).catch(() => undefined);
  }
}
