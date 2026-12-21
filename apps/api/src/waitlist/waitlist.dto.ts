import { ApiProperty } from '@nestjs/swagger';

export class WaitlistOfferDto {
  @ApiProperty() id!: string;
  @ApiProperty({ format: 'date-time' }) startsAt!: string;
  @ApiProperty({ format: 'date-time' }) endsAt!: string;
  @ApiProperty({ enum: ['OFFERED', 'ACCEPTED', 'DECLINED', 'EXPIRED'] }) status!: string;
  @ApiProperty({ format: 'date-time', description: 'Accept before this time; afterwards the slot is offered onward' }) expiresAt!: string;
  @ApiProperty({ nullable: true, type: String, description: 'Held booking created on accept; confirm it with POST /bookings/{id}/confirm. For a CLINIC offer the booking is already CONFIRMED' }) bookingId!: string | null;
  @ApiProperty({ enum: ['KIORLY', 'CLINIC'], description: 'G-P0-03: KIORLY = the Kiorly autofill (rows stored before the rename read as KIORLY too); CLINIC = the Clinic offered it (WAITLIST_OFFER) and holds the slot' }) source!: string;
}
export class WaitlistDoctorDto {
  @ApiProperty() id!: string;
  @ApiProperty({ nullable: true, type: String }) nameEn!: string | null;
  @ApiProperty({ nullable: true, type: String }) nameAr!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'Launch specialty code' }) specialty!: string | null;
  @ApiProperty({ nullable: true, type: String }) photoUrl!: string | null;
}
export class WaitlistEntryDto {
  @ApiProperty() id!: string;
  @ApiProperty() providerId!: string;
  @ApiProperty({ type: WaitlistDoctorDto, nullable: true, description: 'Doctor summary so clients need not fetch the profile per entry' }) doctor!: WaitlistDoctorDto | null;
  @ApiProperty({ nullable: true, type: String }) clinicNameEn!: string | null;
  @ApiProperty({ nullable: true, type: String }) clinicNameAr!: string | null;
  @ApiProperty() typeId!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) preferredFrom!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) preferredTo!: string | null;
  @ApiProperty({ enum: ['WAITING', 'OFFERED', 'BOOKED', 'CANCELLED', 'EXPIRED'] }) status!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
  @ApiProperty({ type: [WaitlistOfferDto] }) offers!: WaitlistOfferDto[];
}
export class WaitlistScanResultDto {
  @ApiProperty() offersCreated!: number;
  @ApiProperty() offersExpired!: number;
}
