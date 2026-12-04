package com.ingoau.ham

import android.app.Application
import android.util.Log
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import com.ingoau.ham.data.HamRepository
import com.ingoau.ham.data.Phase
import com.ingoau.ham.data.RealServices
import com.ingoau.ham.data.Services
import com.ingoau.ham.demo.DemoOptions
import com.ingoau.ham.demo.DemoServices
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class HamApp : Application() {
    /** Lives as long as the app. A failure in one job is logged, not a crash. */
    val scope = CoroutineScope(
        SupervisorJob() + Dispatchers.Main.immediate + CoroutineExceptionHandler { _, e -> Log.e("HamApp", "Background job failed", e) },
    )

    lateinit var repository: HamRepository
        private set

    var demo: DemoOptions? = null
        private set

    private var lockJob: Job? = null

    override fun onCreate() {
        super.onCreate()
        repository = HamRepository(RealServices(this), scope)
        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) {
                lockJob?.cancel()
                repository.recheck()
                val phase = repository.phase.value
                if (phase is Phase.Ready) repository.syncSoon()
            }

            override fun onStop(owner: LifecycleOwner) {
                lockJob?.cancel()
                // Locks after a minute in the background.
                lockJob = scope.launch {
                    delay(LOCK_AFTER_MS)
                    repository.lock()
                }
            }
        })
    }

    /** Switch to demo mode (debug builds only). */
    fun startDemo(options: DemoOptions) {
        if (!BuildConfig.DEBUG || demo == options) return
        demo = options
        repository.lock()
        repository = HamRepository(DemoServices(options) as Services, scope)
        if (options.screen == null || options.screen == "pair") repository.unlock()
    }

    companion object {
        const val LOCK_AFTER_MS = 60_000L
    }
}
