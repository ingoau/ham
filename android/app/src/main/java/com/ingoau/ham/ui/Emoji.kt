package com.ingoau.ham.ui

private val EMOJI = mapOf(
    "smile" to "😄", "slightly_smiling_face" to "🙂", "grinning" to "😀", "joy" to "😂", "wink" to "😉", "heart" to "❤️",
    "sparkles" to "✨", "fire" to "🔥", "rocket" to "🚀", "tada" to "🎉", "star" to "⭐", "zap" to "⚡", "sunny" to "☀️",
    "coffee" to "☕", "palm_tree" to "🌴", "airplane" to "✈️", "house" to "🏠", "house_with_garden" to "🏡", "car" to "🚗",
    "computer" to "💻", "keyboard" to "⌨️", "books" to "📚", "book" to "📖", "pencil2" to "✏️", "memo" to "📝",
    "calendar" to "📅", "spiral_calendar_pad" to "🗓️", "date" to "📅", "speech_balloon" to "💬", "headphones" to "🎧",
    "musical_note" to "🎵", "video_game" to "🎮", "zzz" to "💤", "sleeping" to "😴", "thermometer" to "🌡️",
    "face_with_thermometer" to "🤒", "mask" to "😷", "hamburger" to "🍔", "pizza" to "🍕", "bento" to "🍱",
    "t-rex" to "🦖", "sauropod" to "🦕", "dog" to "🐶", "cat" to "🐱", "tree" to "🌳", "evergreen_tree" to "🌲",
    "seedling" to "🌱", "earth_americas" to "🌎", "earth_asia" to "🌏", "earth_africa" to "🌍", "hammer_and_wrench" to "🛠️",
    "wrench" to "🔧", "gear" to "⚙️", "bulb" to "💡", "eyes" to "👀", "wave" to "👋", "raised_hands" to "🙌",
    "+1" to "👍", "thumbsup" to "👍", "pray" to "🙏", "muscle" to "💪", "brain" to "🧠", "ship" to "🚢", "anchor" to "⚓",
    "red_circle" to "🔴", "large_green_circle" to "🟢", "large_yellow_circle" to "🟡", "no_entry" to "⛔",
    "construction" to "🚧", "white_check_mark" to "✅", "x" to "❌", "warning" to "⚠️", "school" to "🏫", "mortar_board" to "🎓",
)

/** A Slack status emoji as a character, or "" for a custom one. */
fun emojiFor(code: String): String = EMOJI[code.trim().trim(':')] ?: ""
