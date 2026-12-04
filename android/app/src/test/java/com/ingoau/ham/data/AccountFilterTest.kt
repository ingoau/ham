package com.ingoau.ham.data

import com.ingoau.ham.sync.RemoteStatus
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AccountFilterTest {
    @Test
    fun `filters survive being saved as strings`() {
        val all = listOf(
            AccountFilter.Group("g:1"),
            AccountFilter.Tag("t1"),
            AccountFilter.Status(RemoteStatus.SigningIn),
            AccountFilter.Pending,
            AccountFilter.Pinned,
        )
        assertEquals(all, all.map { decodeAccountFilter(it.encode()) })
        assertNull(decodeAccountFilter("s:Nope"))
        assertNull(decodeAccountFilter("?"))
    }
}
