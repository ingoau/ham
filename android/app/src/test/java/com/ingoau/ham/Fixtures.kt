package com.ingoau.ham

import java.io.File

/** The fixtures shared with the desktop's tests, in the repo's tests/fixtures/. */
object Fixtures {
    val dir: File = File(System.getProperty("ham.fixtures") ?: "../../tests/fixtures").also {
        require(it.isDirectory) { "No fixtures at ${it.absolutePath}" }
    }

    fun text(name: String): String = File(dir, name).readText()
}
