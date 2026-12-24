/** The home page: the app's download as a QR code, for the phone beside this screen. */
import { qrCode } from './qr.js'

document.getElementById('qr').append(qrCode(`${location.origin}/app`))
