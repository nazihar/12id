/**
 Which mediator invitation to use, and whether a failed mediation may be retried with a new one.

 Two framework facts drive this:
 - It deletes the mediation record when the invitation differs from the stored one, so a wallet must keep presenting the
   invitation it onboarded with.
 - A spent single-use invitation fails silently: the holder only sees a timeout. The failure cannot be told apart from a
   network problem, so the decision must not depend on it.
*/
enum MediatorInvitationPolicy {
    enum Start: Equatable {
        /// First onboarding: fetch an invitation from the platform.
        case fetchNew

        /// Every later launch: the invitation this wallet mediated through, unchanged.
        case usePersisted(String)
    }

    enum Recovery {
        /// Mint a new invitation, persist it and initialise once more.
        case fetchNewAndRetry

        /// Report the mediator as unavailable; the next initialise tries the same invitation again.
        case giveUp
    }

    static func start(persistedInvitationUrl: String?) -> Start {
        return persistedInvitationUrl.map { .usePersisted($0) } ?? .fetchNew
    }

    /// After mediation failed. Re-mediating is only safe while the wallet has no connections to organisations: their DID
    /// documents carry routing keys registered with the old mediation, and messages for them would be lost silently.
    static func afterMediationFailure(hasOrganisationConnections: Bool, alreadyRetried: Bool) -> Recovery {
        return alreadyRetried || hasOrganisationConnections ? .giveUp : .fetchNewAndRetry
    }
}
