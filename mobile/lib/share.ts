import { Linking } from 'react-native';

/**
 * Opens WhatsApp with pre-filled handoff text (Principle XV — the existing share
 * target). This app makes no network call itself: the URL scheme hands the text
 * to WhatsApp on the device, so sharing works fully offline.
 */
export async function shareViaWhatsapp(text: string): Promise<void> {
  const encoded = encodeURIComponent(text);
  const appUrl = `whatsapp://send?text=${encoded}`;
  if (await Linking.canOpenURL(appUrl)) {
    await Linking.openURL(appUrl);
    return;
  }
  await Linking.openURL(`https://wa.me/?text=${encoded}`);
}
