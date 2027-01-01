import { FEATURES, type ServerFeatures } from './features'

/** What a guide needs switched on to be true: a product flag (features.ts) or a server switch (AI, payments, invoices). */
export type ArticleNeeds = 'cameraSync' | 'drive' | 'driveImport' | 'aiEnhance' | 'ai' | 'payments' | 'paymentsOff' | 'invoices'
export interface Article { id: string; title: string; answer: string; tags: string[]; video?: { en: string; hi: string }; needs?: ArticleNeeds }

/** The help guides: the studio's Help page and the support assistant (apps/api services/support-ai.ts) read the same ones. */
export const ARTICLES: Article[] = [
  { id: 'face-miss', needs: 'ai', title: 'Guests say the selfie finds no photos', tags: ['face search', 'guests', 'selfie'],
    answer: 'Face search needs a clear, front-facing selfie in good light. Ask the guest to remove sunglasses and retake it. If photos were uploaded in the last few minutes, indexing may still be running: check the event’s People tab. Face search must be on in Event settings → Privacy.' },
  { id: 'pin', title: 'Change or reset an event PIN', tags: ['pin', 'privacy', 'share'],
    answer: 'Open the event and click Share. On the Link tab, under PIN, press New PIN. The old PIN stops working straight away; guests already inside stay signed in. Send the new PIN with Send on WhatsApp or the Message tab. You can also do it in the event’s Settings tab, under Who can open the gallery.' },
  { id: 'ftp', needs: 'cameraSync', title: 'Set up camera FTP (Camera sync)', tags: ['camera', 'ftp', 'live'],
    answer: 'Go to Camera sync → Add camera, pick the event and album, and copy the server, username and password into your camera’s FTP settings (Canon: Network settings → FTP transfer). Use passive mode and port 21. Photos appear in the album within seconds.' },
  { id: 'drive', needs: 'driveImport', title: 'Import photos from Google Drive', tags: ['drive', 'import', 'upload', 'google'],
    answer: 'The studio owner connects Google Drive once, in Settings → Google Drive. Then make a Drive gallery: Drive galleries → New Drive gallery (or New event → Drive gallery). Open it, press From Drive, and pick folders or photos in Google’s window. Each folder becomes an album; you can rename them before importing. JPG, PNG, HEIC and WebP photos up to 200 MB each come in, up to 5,000 per import; RAW files and videos are skipped. The full-size photos stay in your Drive, so don’t delete them there: guests’ full-size downloads come from it. Each photo counts as one on your plan. A storage gallery takes uploads only, so it has no From Drive button. A photo already in the event is skipped. The import carries on if you close the window. Google often shows Frameline only the photos you select, not a whole folder: press Open next to the folder’s name, click one photo, press the End key until you reach the last one (Google loads 50 at a time and only selects what it has loaded), then press Ctrl+A and Select. Add more photos adds another folder to the same import. Google Photos albums can’t be picked; put the photos in a Drive folder first.' },
  { id: 'drive-originals', needs: 'drive', title: 'Drive gallery or storage gallery: which to choose', tags: ['drive', 'storage', 'originals', 'google'],
    answer: 'A Drive gallery takes its photos from Google Drive only: the full-size files stay in your Drive, Frameline keeps a 2048 px copy for guests, and guests can’t add their own photos. A storage gallery takes uploads from your computer: Frameline keeps the full-size files, and guests can add photos if you allow it. You choose when you create the event, and the two never mix. While a gallery is still empty you can change it in its Settings, under Where photos come from. Galleries made before January 2027 keep taking both, if your studio can upload from a computer. If you use Frameline through Studio AutoPilot without a Frameline plan, you have Drive galleries only, and uploading from a computer is off in every gallery. Uploads, storage and guest uploads come with a Frameline plan: open the Plan page and press WhatsApp us. If Drive is disconnected or the files are deleted there, guests get the 2048 px copy instead. Deleting a photo in Frameline leaves it in your Drive.' },
  { id: 'refund', needs: 'payments', title: 'Refund a photo order', tags: ['refund', 'store', 'orders'],
    answer: 'Open Sell photos → Orders, click the order and choose Refund. Say why (the buyer sees it). The money goes back to the buyer in 5–7 days and your share comes out of your wallet.' },
  { id: 'gst', needs: 'invoices', title: 'Get a GST invoice', tags: ['gst', 'invoice', 'billing'],
    answer: 'Add your GSTIN in Settings → Billing and GST. Every plan, pack and wallet top-up then has a tax invoice under Settings → Invoices.' },
  { id: 'watermark', title: 'Watermark missing on downloads', tags: ['watermark', 'downloads'],
    answer: 'Check Watermark (in More) → More options → Add it to. “Guest downloads” must be on for downloads to carry the watermark (and “Full-size downloads” when the gallery lets guests save full-size files). A change applies to the next download. Photos shown while guests browse aren’t watermarked.' },
  { id: 'expiry', needs: 'payments', title: 'What happens when an event expires', tags: ['expiry', 'renew', 'plan'],
    answer: 'A gallery stays open for a year after the event date (or a year from when you create it, for an event already past). After that, guests see a “This gallery has closed” page; your photos stay in Frameline. Renew it for another year from the event’s ⋯ menu → Renew, or from Home when it shows under Needs you: half price from your wallet, or the full price by UPI or card. Or choose “Send a link” so your client pays your price for it.' },
  { id: 'expiry-free', needs: 'paymentsOff', title: 'What happens when an event expires', tags: ['expiry', 'renew', 'plan'],
    answer: 'A gallery stays open for a year after the event date (or a year from when you create it, for an event already past). After that, guests see a “This gallery has closed” page; your photos stay in Frameline. Renew it for another year from the event’s ⋯ menu → Renew, or from Home when it shows under Needs you. Renewing is free while we’re starting out.' },
  { id: 'limit', needs: 'payments', title: 'Increase an event’s photo limit', tags: ['limit', 'pack', 'photos'],
    answer: 'Open Plan and billing → Buy an event pack and pick the event. The extra photos are added straight away and last 12 months.' },
  { id: 'limit-free', needs: 'paymentsOff', title: 'How many photos an event can hold', tags: ['limit', 'pack', 'photos'],
    answer: 'Each event holds up to 25,000 photos. Your plan also has a total for all your events, shown on the Plan page; a new studio’s free trial holds 3,000 photos. For more room, open the Plan page and press WhatsApp us.' },
  { id: 'team', title: 'Add a second shooter who can only upload', tags: ['team', 'uploader', 'roles'],
    answer: 'Go to Settings → Team, enter their email and pick Uploader. Uploaders can add photos to events you assign but can’t delete, share or see sales.' },
  { id: 'quickstart', title: 'Quick start: your first event in 5 minutes', tags: ['tutorial', 'start'],
    answer: 'Create an event, upload photos, then share the link or QR from the event’s Share button.' },
  { id: 'enhance', needs: 'aiEnhance', title: 'AI enhance: fix exposure and skin in one click', tags: ['tutorial', 'ai', 'enhance'],
    answer: 'Open a photo, click Enhance, pick a template or write a prompt, then compare before and after. Each enhance is paid from your wallet.' },
]


/** The guides that are true right now: never one for a switched-off feature. */
export function availableArticles(server: Pick<ServerFeatures, 'ai' | 'payments' | 'seller'> & Partial<Pick<ServerFeatures, 'drive' | 'driveImport'>>): Article[] {
  const on = (n: ArticleNeeds) => (n === 'ai' ? server.ai : n === 'payments' ? server.payments : n === 'paymentsOff' ? !server.payments : n === 'invoices' ? !!server.seller
    : n === 'drive' || n === 'driveImport' ? server[n] === true : FEATURES[n])
  return ARTICLES.filter((a) => !a.needs || on(a.needs))
}
