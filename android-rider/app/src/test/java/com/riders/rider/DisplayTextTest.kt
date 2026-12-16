package com.riders.rider

import com.riders.rider.core.text.formatMotorcycleText
import com.riders.rider.core.text.formatStopHint
import com.riders.rider.core.text.motorcycleName
import org.junit.Assert.assertEquals
import org.junit.Test

class DisplayTextTest {
    @Test
    fun motorcycleDetailsUseTitleCaseAndKeepCodes() {
        assertEquals("Hyndai Bingo", formatMotorcycleText("HYNDAI BINGO"))
        assertEquals("Honda Ace", formatMotorcycleText("honda ace"))
        assertEquals("Black", formatMotorcycleText("BLACK"))
        assertEquals("White", formatMotorcycleText("white"))
        assertEquals("TVS Apache", formatMotorcycleText("tvs apache"))
        assertEquals("Honda CB125", formatMotorcycleText("honda cb125"))
        assertEquals("CB", formatMotorcycleText("cb"))
        assertEquals("XL", formatMotorcycleText("xl"))
        assertEquals("BMW G310", motorcycleName("bmw", "g310"))
        assertEquals("", formatMotorcycleText("   "))
    }

    @Test
    fun hintsUseSentenceCaseAndKeepAcronyms() {
        assertEquals("Next to the park", formatStopHint("NEXT TO THE PARK"))
        assertEquals("Opposite OK supermarket", formatStopHint("opposite OK SUPERMARKET"))
        assertEquals("Next to the CBD", formatStopHint("next to the cbd"))
        assertEquals("Gate B12", formatStopHint("gate b12"))
        assertEquals("Shop 4", formatStopHint("shop 4"))
        assertEquals("Blue gate", formatStopHint("  Blue gate  "))
        assertEquals("Next to the park", formatStopHint("NeXt To THE park"))
        assertEquals("", formatStopHint(""))
        assertEquals("", formatStopHint("   "))
    }
}
