# Recorder tab layout

- Give the iOS Library's artwork and disclosure arrows explicit layout slots. The surrounding screen owns safe-area placement, so each hosted symbol can stay centered inside its slot while rows mount or scroll.
- Use the Record scroll layout to place the transport on its first render. The Record screen no longer repaints in response to a separate viewport measurement. Short viewports can scroll, and the web capture form keeps its vertical placement.
- Verify the tab transitions with iPhone simulator recordings and a populated Library. Exercise repeated tab changes, a new recording on an Android emulator, and short and wide Chromium viewports.
