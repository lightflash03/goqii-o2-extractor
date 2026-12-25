"""GOQii Smart O2 — pull steps/sleep/HR/SpO2 off the watch over BLE.

No phone, no app, no cloud. Protocol reverse-engineered from the vendor app
(com.betaout.GOQii). MIT License — use on devices you own.
"""

__version__ = "1.0.0"

from . import protocol  # noqa: F401

__all__ = ["protocol", "__version__"]
