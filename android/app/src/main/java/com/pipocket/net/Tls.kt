package com.pipocket.net

import com.pipocket.data.Settings
import okhttp3.CertificatePinner
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import java.io.ByteArrayInputStream
import java.net.Socket
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.util.Base64
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLEngine
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509ExtendedTrustManager
import javax.net.ssl.X509TrustManager

/**
 * TLS wiring per DESIGN.md:
 * - pairing uses a trust-all TrustManager for the single GET /api/v1/ca-pem fetch (TOFU);
 * - afterwards every call validates the chain against the stored CA DER and additionally
 *   pins the CA's SPKI SHA-256 via OkHttp's CertificatePinner (pinned on any chain member).
 */
object Tls {

    private val trustAllManager = object : X509ExtendedTrustManager() {
        override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = Unit
        override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) = Unit
        override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String, socket: Socket) = Unit
        override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String, socket: Socket) = Unit
        override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String, engine: SSLEngine) = Unit
        override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String, engine: SSLEngine) = Unit
        override fun getAcceptedIssuers(): Array<X509Certificate> = arrayOf()
    }

    fun trustAllClient(): OkHttpClient = OkHttpClient.Builder()
        .sslSocketFactory(contextFor(trustAllManager).socketFactory, trustAllManager)
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .build()

    fun pinnedClient(settings: Settings): OkHttpClient {
        val ca = certificateFromDer(settings.caDerBytes())
        val keyStore = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
            load(null, null)
            setCertificateEntry("pi-pocket-ca", ca)
        }
        val trustManager = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
            .apply { init(keyStore) }
            .trustManagers
            .filterIsInstance<X509TrustManager>()
            .first()
        val pin = "sha256/" + Base64.getEncoder()
            .encodeToString(MessageDigest.getInstance("SHA-256").digest(ca.publicKey.encoded))
        return OkHttpClient.Builder()
            .sslSocketFactory(contextFor(trustManager).socketFactory, trustManager)
            .certificatePinner(
                CertificatePinner.Builder()
                    .add(settings.url.toHttpUrl().host, pin)
                    .build()
            )
            .connectTimeout(10, TimeUnit.SECONDS)
            // Transcription can take seconds (DESIGN: first call 2-10 s).
            .readTimeout(60, TimeUnit.SECONDS)
            .build()
    }

    fun certificateFromDer(der: ByteArray): X509Certificate =
        CertificateFactory.getInstance("X.509").generateCertificate(ByteArrayInputStream(der)) as X509Certificate

    fun certificateDerFromPem(pem: String): ByteArray =
        certificateFromPem(pem).encoded

    fun certificateFromPem(pem: String): X509Certificate =
        CertificateFactory.getInstance("X.509")
            .generateCertificate(ByteArrayInputStream(pem.toByteArray(Charsets.US_ASCII))) as X509Certificate

    fun spkiSha256Hex(der: ByteArray): String =
        MessageDigest.getInstance("SHA-256")
            .digest(certificateFromDer(der).publicKey.encoded)
            .joinToString("") { "%02x".format(it) }

    private fun contextFor(tm: X509TrustManager): SSLContext =
        SSLContext.getInstance("TLS").apply { init(null, arrayOf(tm), null) }
}
