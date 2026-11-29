// DEV ONLY: canned explanation used to review the UI layout without a Firebase project.
// Never imported in production builds (guarded by import.meta.env.DEV).
import type { Readback } from '../lib/decode';
import { explainPrompt, onDeviceBlock, route, type DeviceState } from '../lib/ai';
import { scanPrompt } from '../lib/redact';

export async function mockExplain(rb: Readback, lang: string, where: string, allowCloud = true, device: DeviceState = 'unsupported') {
  await new Promise((r) => setTimeout(r, where === 'loading' ? 1e9 : 400));
  const prompt = explainPrompt(rb, lang);
  if (!scanPrompt(prompt).ok) {
    return { status: 'error' as const, message: 'Leak check stopped the call: the prompt still had a raw address, long hex, or email.' };
  }
  const routed = route(lang, prompt.length, allowCloud, device);
  if ('blocked' in routed) return { status: 'error' as const, message: routed.blocked };
  const block = onDeviceBlock(routed.mode, device === 'available');
  if (block) return { status: 'error' as const, message: block };
  const source = routed.mode === 'only_in_cloud' || routed.mode === 'prefer_in_cloud' || (routed.mode === 'prefer_on_device' && device !== 'available')
    ? 'in_cloud' as const : 'on_device' as const;
  const reason = routed.reason;
  return {
    status: 'done' as const,
    data: rb.kind.includes('setApprovalForAll') ? {
      headline: '[OPERATOR] would get every Azuki NFT in your wallet.',
      whatHappens: [
        'This is not a role check. It is an on-chain approval for the whole collection.',
        '[OPERATOR] could transfer any Azuki you hold now or buy later, without asking again.',
        'The approval stays until you revoke it.',
      ],
      worstCase: 'Your Azuki NFTs are moved to another wallet and sold within minutes.',
      checks: ['Real Discord role checks only ask for a sign-in message, never an approval.', 'Is [OPERATOR] a marketplace you are listing on right now?'],
    } : lang === 'hi' ? {
      headline: '[SPENDER] कभी भी आपका सारा USDC निकाल सकता है, और कोई आखिरी तारीख नहीं है।',
      whatHappens: [
        'यह लॉगिन नहीं है। यह [SPENDER] को Permit2 की अनुमति देता है।',
        'रकम सबसे बड़ी सीमा पर है, इसलिए आपके वॉलेट का सारा USDC अभी और आगे भी इसमें आता है।',
        '[SPENDER] इस साइन को खुद भेज सकता है। आपको दूसरी बार नहीं पूछा जाएगा।',
      ],
      worstCase: 'साइन करते ही [SPENDER] आपका सारा USDC निकाल सकता है।',
      checks: ['क्या आपने खुद टाइप की हुई साइट पर स्वैप शुरू किया था?', 'क्या [SPENDER] उसी साइट का राउटर है? ब्लॉक एक्सप्लोरर पर जाँचिए।', 'अगर साइन कर चुके हैं, तो Permit2 की अनुमति रद्द कीजिए।'],
    } : {
      headline: '[SPENDER] could empty your USDC at any time, with no end date.',
      whatHappens: [
        'This is not a login. It sets a Permit2 allowance for [SPENDER].',
        'The amount is the maximum Permit2 allows, so it covers all the USDC in [YOUR_WALLET], now and later.',
        'The spender can submit this signature themselves. You will not see another prompt.',
      ],
      worstCase: '[SPENDER] moves all your USDC out of [YOUR_WALLET] minutes after you sign.',
      checks: ['Did you start a swap on a site you typed yourself?', 'Is [SPENDER] the router of that site? Look it up on a block explorer.', 'If you already signed, revoke the Permit2 allowance.'],
    },
    receipt: { source, mode: routed.mode, reason, reasonKey: routed.key, reasonVars: routed.vars, ms: source === 'on_device' ? 1840 : 2310, sent: prompt, model: source === 'on_device' ? 'Gemini Nano (Chrome)' : 'gemini-3.5-flash-lite' },
  };
}
