package com.ingoau.ham.data

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import androidx.core.util.AtomicFile
import com.ingoau.ham.sync.HamJson
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/** An open store: the data key, held in memory until the app locks. */
class StoreSession internal constructor(internal val dataKey: ByteArray) {
    fun close() = dataKey.fill(0)
}

/** Where the store lives, so demo mode can keep it in memory. */
interface StoreBackend {
    fun exists(): Boolean

    /** Make a new, empty store. Call within the authentication window. */
    fun create(): Pair<StoreSession, StoreData>

    /** Decrypt the store. Call within the authentication window. */
    fun open(): Pair<StoreSession, StoreData>

    /** Encrypt and write. Needs only the session, not a fresh authentication. */
    fun save(session: StoreSession, data: StoreData)

    /** Delete the file and the key. */
    fun wipe()
}

class StoreUnreadable(message: String, cause: Throwable? = null) : Exception(message, cause)

/**
 * One file in app-private storage, encrypted with AES-GCM.
 *
 * The file holds a random data key wrapped by a Keystore key that needs the user to have
 * authenticated in the last 30 seconds (fingerprint, face or screen lock), and the data encrypted
 * with that data key. Unlocking unwraps the data key once and keeps it in memory, so writes later in
 * the session (after a sync, say) don't need the Keystore key, and an expiring authentication can't
 * fail half-way through. Locking forgets it.
 */
class SecureStore(context: Context) : StoreBackend {
    private val file = AtomicFile(File(context.filesDir, FILE_NAME))
    private val random = SecureRandom()

    override fun exists(): Boolean = file.baseFile.exists()

    override fun create(): Pair<StoreSession, StoreData> {
        val master = newMasterKey()
        val dataKey = ByteArray(32).also(random::nextBytes)
        val wrapIv: ByteArray
        val wrapped: ByteArray
        Cipher.getInstance(TRANSFORM).run {
            init(Cipher.ENCRYPT_MODE, master)
            wrapIv = iv
            updateAAD(WRAP_AAD)
            wrapped = doFinal(dataKey)
        }
        val session = StoreSession(dataKey)
        val data = StoreData()
        write(wrapIv, wrapped, session, data)
        return session to data
    }

    override fun open(): Pair<StoreSession, StoreData> {
        val bytes = try {
            file.readFully()
        } catch (e: Exception) {
            throw StoreUnreadable("Couldn't read the store.", e)
        }
        try {
            DataInputStream(bytes.inputStream()).use { input ->
                val magic = ByteArray(4).also(input::readFully)
                if (!magic.contentEquals(MAGIC) || input.readUnsignedByte() != FORMAT) throw StoreUnreadable("Unknown store format.")
                val wrapIv = input.readBlock()
                val wrapped = input.readBlock()
                val dataIv = input.readBlock()
                val sealed = input.readBlock()
                val master = masterKey() ?: throw StoreUnreadable("The store's key is gone.")
                val dataKey = Cipher.getInstance(TRANSFORM).run {
                    init(Cipher.DECRYPT_MODE, master, GCMParameterSpec(128, wrapIv))
                    updateAAD(WRAP_AAD)
                    doFinal(wrapped)
                }
                val plain = Cipher.getInstance(TRANSFORM).run {
                    init(Cipher.DECRYPT_MODE, SecretKeySpec(dataKey, "AES"), GCMParameterSpec(128, dataIv))
                    updateAAD(DATA_AAD)
                    doFinal(sealed)
                }
                val data = HamJson.decodeFromString(StoreData.serializer(), plain.decodeToString())
                plain.fill(0)
                return StoreSession(dataKey) to data
            }
        } catch (e: StoreUnreadable) {
            throw e
        } catch (e: android.security.keystore.KeyPermanentlyInvalidatedException) {
            throw StoreUnreadable("The screen lock changed, so the store can't be opened.", e)
        }
    }

    override fun save(session: StoreSession, data: StoreData) {
        val (wrapIv, wrapped) = DataInputStream(file.readFully().inputStream()).use { input ->
            input.skipBytes(5)
            input.readBlock() to input.readBlock()
        }
        write(wrapIv, wrapped, session, data)
    }

    private fun write(wrapIv: ByteArray, wrapped: ByteArray, session: StoreSession, data: StoreData) {
        val plain = HamJson.encodeToString(StoreData.serializer(), data).encodeToByteArray()
        val dataIv = ByteArray(12).also(random::nextBytes)
        val sealed = Cipher.getInstance(TRANSFORM).run {
            init(Cipher.ENCRYPT_MODE, SecretKeySpec(session.dataKey, "AES"), GCMParameterSpec(128, dataIv))
            updateAAD(DATA_AAD)
            doFinal(plain)
        }
        plain.fill(0)
        val out = ByteArrayOutputStream()
        DataOutputStream(out).use {
            it.write(MAGIC)
            it.writeByte(FORMAT)
            it.writeBlock(wrapIv)
            it.writeBlock(wrapped)
            it.writeBlock(dataIv)
            it.writeBlock(sealed)
        }
        val stream = file.startWrite()
        try {
            stream.write(out.toByteArray())
            file.finishWrite(stream)
        } catch (e: Exception) {
            file.failWrite(stream)
            throw e
        }
    }

    override fun wipe() {
        file.delete()
        runCatching { keyStore().deleteEntry(KEY_ALIAS) }
    }

    private fun keyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun masterKey(): SecretKey? = keyStore().getKey(KEY_ALIAS, null) as SecretKey?

    private fun newMasterKey(): SecretKey {
        runCatching { keyStore().deleteEntry(KEY_ALIAS) }
        val spec = KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setUserAuthenticationRequired(true)
            // The screen lock opens it too, so a new fingerprint mustn't lock the store away.
            .setInvalidatedByBiometricEnrollment(false)
            .apply {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    setUserAuthenticationParameters(AUTH_WINDOW_SEC, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
                } else {
                    @Suppress("DEPRECATION")
                    setUserAuthenticationValidityDurationSeconds(AUTH_WINDOW_SEC)
                }
            }
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(spec)
            generateKey()
        }
    }

    private fun DataOutputStream.writeBlock(b: ByteArray) {
        writeInt(b.size)
        write(b)
    }

    private fun DataInputStream.readBlock(): ByteArray {
        val n = readInt()
        if (n < 0 || n > 64 * 1024 * 1024) throw StoreUnreadable("The store is damaged.")
        return ByteArray(n).also(::readFully)
    }

    companion object {
        const val FILE_NAME = "ham.store"
        const val KEY_ALIAS = "ham-store-key"
        const val AUTH_WINDOW_SEC = 30
        private const val TRANSFORM = "AES/GCM/NoPadding"
        private const val FORMAT = 1
        private val MAGIC = "HAMS".encodeToByteArray()
        private val WRAP_AAD = "ham-store-key-v1".encodeToByteArray()
        private val DATA_AAD = "ham-store-data-v1".encodeToByteArray()
    }
}

/** A store that lives only in memory (demo mode). */
class MemoryStore(private var data: StoreData?) : StoreBackend {
    override fun exists() = data != null
    override fun create(): Pair<StoreSession, StoreData> = (StoreSession(ByteArray(32)) to StoreData()).also { data = it.second }
    override fun open(): Pair<StoreSession, StoreData> = StoreSession(ByteArray(32)) to (data ?: StoreData())
    override fun save(session: StoreSession, data: StoreData) {
        this.data = data
    }

    override fun wipe() {
        data = null
    }
}
