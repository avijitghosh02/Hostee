type TenantLoginIdAvailability = (loginId: string) => Promise<boolean>;

export const generateTenantLoginId = async (
  hotelName: string,
  isAvailable: TenantLoginIdAvailability,
): Promise<string> => {
  let namePart = hotelName.replace(/[^a-zA-Z]/g, '').toUpperCase().substring(0, 3);
  if (namePart.length === 0) {
    namePart = 'HTL';
  }

  const randomLength = 6 - namePart.length;
  const chars = '0123456789';

  while (true) {
    let randomPart = '';
    for (let index = 0; index < randomLength; index += 1) {
      randomPart += chars.charAt(Math.floor(Math.random() * chars.length));
    }

    const loginId = `${namePart}${randomPart}`;
    if (await isAvailable(loginId)) {
      return loginId;
    }
  }
};
