"""The encryption key of the Garmin tokens, in the Windows Credential Manager (keyring), protected by the Windows user
account: the data folder alone cannot be decrypted.
"""

import keyring
from cryptography.fernet import Fernet
from keyring.backends import fail
from keyring.errors import PasswordDeleteError

MASTER_KEY = "master-key"


class SecretStore:
    def __init__(self, service: str):
        self.service = service
        if isinstance(keyring.get_keyring(), fail.Keyring):
            raise RuntimeError("No hay almacén de credenciales del sistema (keyring): no se pueden guardar las claves de forma segura.")

    def fernet(self) -> Fernet:
        key = keyring.get_password(self.service, MASTER_KEY)
        if not key:
            key = Fernet.generate_key().decode()
            self._set(MASTER_KEY, key)
        return Fernet(key)

    def delete_all(self) -> None:
        try:
            keyring.delete_password(self.service, MASTER_KEY)
        except PasswordDeleteError:
            pass

    def _set(self, name: str, value: str) -> None:
        keyring.set_password(self.service, name, value)
        # Fail closed: a key that was not stored would leave unreadable data
        if keyring.get_password(self.service, name) != value:
            raise RuntimeError(f"No se pudo guardar '{name}' en el almacén de credenciales.")
